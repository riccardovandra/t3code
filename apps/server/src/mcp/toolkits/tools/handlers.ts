import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { ServerSettings, ServerSettingsPatch } from "@t3tools/contracts/settings";
import type { SkillInstallTarget } from "@t3tools/contracts/skills";
import { skillsDisabledPatch } from "@t3tools/shared/agentTools";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as Environment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as SkillLibrary from "../../../skills/SkillLibrary.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { ToolsToolkit } from "./tools.ts";

function toolsState(settings: ServerSettings, projectId: ProjectId | undefined) {
  const resolved = resolveProjectSettings(settings, projectId ?? null).settings;
  return { disabledSkills: [...resolved.disabledSkills] };
}

/** Every requested switch as one patch, so they land in one write. */
function toolsUpdatePatch(
  current: ServerSettings,
  projectId: ProjectId | null,
  input: {
    readonly skills?:
      | ReadonlyArray<{ readonly name: string; readonly enabled: boolean }>
      | undefined;
  },
): ServerSettingsPatch {
  let next = current;
  for (const enabled of [true, false]) {
    const names = (input.skills ?? [])
      .filter((skill) => skill.enabled === enabled)
      .map((skill) => skill.name);
    if (names.length > 0) {
      next = applyServerSettingsPatch(next, skillsDisabledPatch(next, projectId, names, !enabled));
    }
  }
  if (projectId !== null) {
    return {
      projectSettingsOverrides: { [projectId]: next.projectSettingsOverrides[projectId] ?? null },
    } as ServerSettingsPatch;
  }
  return input.skills === undefined ? {} : { disabledSkills: next.disabledSkills };
}

const access = Effect.gen(function* () {
  const context = yield* readCaller();
  const environment = yield* Environment.ServerEnvironment;
  const descriptor = yield* environment.getDescriptor;
  if (descriptor.environmentId !== context.scope.environmentId)
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: "This credential belongs to another environment.",
    });
  return { settings: yield* Settings.ServerSettingsService };
});

/** The project's checkout, as the target of an install. */
const projectTarget = Effect.fn("ToolsToolkit.projectTarget")(function* (
  projectId: ProjectId | undefined,
) {
  if (projectId === undefined) return { kind: "environment" } satisfies SkillInstallTarget;
  const projects = yield* ProjectService.ProjectService;
  const project = yield* projects.getById(projectId).pipe(Effect.mapError(unavailable));
  if (Option.isNone(project))
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The project was not found.",
    });
  return { kind: "project", cwd: project.value.workspaceRoot } satisfies SkillInstallTarget;
});

const libraryFailure = (error: { readonly message: string }) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

/** Run a change while the calling thread holds its lock, re-checking it first. */
const asCaller = Effect.fn("ToolsToolkit.asCaller")(function* <A, E, R, CR>(
  check: Effect.Effect<unknown, OrchestratorMcpFailure, CR>,
  change: Effect.Effect<A, E, R>,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const executor = yield* ThreadCommandExecutor.ThreadCommandExecutor;
  const guarded = check.pipe(Effect.andThen(change));
  return yield* scope.thread === undefined
    ? guarded
    : executor.withLock(scope.thread.threadId, guarded);
});

export const layer = McpToolAccess.toLayer(ToolsToolkit, {
  t3_tools_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const { settings } = yield* access;
      const current = yield* settings.getSettings.pipe(Effect.mapError(unavailable));
      return toolsState(current, input.projectId);
    }),
  ),
  t3_tools_update: McpToolAccess.writesEnvironment((input, check) =>
    asCaller(
      check,
      Effect.gen(function* () {
        const { settings } = yield* access;
        const projectId = input.projectId ?? null;
        // Built from the settings the write sees, so a concurrent change isn't lost.
        const saved = yield* settings
          .updateSettingsWith((latest) => toolsUpdatePatch(latest, projectId, input))
          .pipe(Effect.mapError(unavailable));
        return toolsState(saved, input.projectId);
      }),
    ),
  ),
  t3_skills_install: McpToolAccess.writesEnvironment((input, check) =>
    asCaller(
      check,
      Effect.gen(function* () {
        const library = yield* SkillLibrary.SkillLibrary;
        const target = yield* projectTarget(input.projectId);
        return yield* library
          .install({ source: input.source, skills: input.skills, target })
          .pipe(Effect.mapError(libraryFailure));
      }),
    ),
  ),
  t3_skills_remove: McpToolAccess.writesEnvironment((input, check) =>
    asCaller(
      check,
      Effect.gen(function* () {
        const library = yield* SkillLibrary.SkillLibrary;
        const target = yield* projectTarget(input.projectId);
        const entry = yield* library
          .remove({ name: input.name, target })
          .pipe(Effect.mapError(libraryFailure));
        return { id: entry.id, name: entry.name, paths: entry.paths };
      }),
    ),
  ),
});
