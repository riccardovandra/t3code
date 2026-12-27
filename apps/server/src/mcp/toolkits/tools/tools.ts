import { ProjectId, TrimmedNonEmptyString } from "@t3tools/contracts/baseSchemas";
import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { SkillTrashEntry } from "@t3tools/contracts/skillTrash";
import {
  InstalledSkillName,
  SkillInstallInput,
  SkillInstallResult,
  SkillSource,
} from "@t3tools/contracts/skills";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ServerEnvironment from "../../../environment/ServerEnvironment.ts";
import * as ThreadCommandExecutor from "../../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as Settings from "../../../serverSettings.ts";
import * as SkillLibrary from "../../../skills/SkillLibrary.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ServerEnvironment.ServerEnvironment,
    Settings.ServerSettingsService,
    ThreadCommandExecutor.ThreadCommandExecutor,
    ProjectService.ProjectService,
    SkillLibrary.SkillLibrary,
  ],
};

/** Omit for the environment; a project id scopes the read or change to that project. */
const Scope = { projectId: Schema.optional(ProjectId) };

const ToolsState = Schema.Struct({ disabledSkills: Schema.Array(Schema.String) });

const ToolsReadTool = Tool.make("t3_tools_read", {
  ...shared,
  description:
    "Read the skills switched off for this environment or one project. MCP servers are read with t3_mcp_servers_read (settings.json, shown in Settings → Tools).",
  parameters: Schema.Struct(Scope),
  success: ToolsState,
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ToolsUpdateTool = Tool.make("t3_tools_update", {
  ...shared,
  description:
    "Turn skills on or off for this environment or one project. Skills are named as agents invoke them. Requires a live full-access/default calling thread. Applies to new agent sessions. MCP servers are switched with t3_mcp_server_update (settings.json, shown in Settings → Tools).",
  parameters: Schema.Struct({
    ...Scope,
    skills: Schema.optional(
      Schema.Array(Schema.Struct({ name: TrimmedNonEmptyString, enabled: Schema.Boolean })),
    ),
  }),
  success: ToolsState,
}).annotate(Tool.Destructive, true);

const SkillsInstallTool = Tool.make("t3_skills_install", {
  ...shared,
  description:
    "Install skills from a source (GitHub owner/repo, git URL, or a folder on this environment) for every agent, the way `npx skills add` does. With projectId they go into that project's .agents/skills; without, into the environment's ~/.agents/skills. Skills may include scripts agents can run: install only sources the user asked for. Requires a live full-access/default calling thread.",
  parameters: Schema.Struct({
    ...Scope,
    source: SkillSource,
    skills: SkillInstallInput.fields.skills,
  }),
  success: SkillInstallResult,
}).annotate(Tool.Destructive, true);

const SkillsRemoveTool = Tool.make("t3_skills_remove", {
  ...shared,
  description:
    "Move a skill from the agents' own skill folders for this environment or one project into T3 Code's skill trash, with every agent's link to it and its lock entry: one installed from a source (with t3_skills_install, the Tools page, or `npx skills`) or put there by hand. Find it with t3_skills_trash_list and put it back with t3_skills_restore. Plugin and built-in skills can only be switched off with t3_tools_update. Requires a live full-access/default calling thread.",
  parameters: Schema.Struct({ ...Scope, name: InstalledSkillName }),
  // The trash entry's id, for t3_skills_restore, and every path it moved there.
  success: Schema.Struct({
    id: SkillTrashEntry.fields.id,
    name: SkillTrashEntry.fields.name,
    paths: SkillTrashEntry.fields.paths,
  }),
}).annotate(Tool.Destructive, true);

export const ToolsToolkit = Toolkit.make(
  ToolsReadTool,
  ToolsUpdateTool,
  SkillsInstallTool,
  SkillsRemoveTool,
);
