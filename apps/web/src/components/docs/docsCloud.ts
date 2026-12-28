import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import * as Atom from "effect/reactivity/Atom";
import { localDocAppPath } from "@t3tools/shared/docsCloudLocal";

import { useRightPanelStore } from "~/rightPanelStore";
import { serverEnvironment } from "~/state/server";

const NO_ENVIRONMENT = Atom.make<string | null | undefined>(null);

/**
 * The UP Docs origin this environment's settings point at: null when it is not
 * set up, undefined while settings are loading, so the panel does not flash the
 * setup prompt.
 */
export function useDocsCloudSetup(environmentId: EnvironmentId | null): string | null | undefined {
  return useAtomValue(
    environmentId === null ? NO_ENVIRONMENT : serverEnvironment.docsCloudSetupAtom(environmentId),
  );
}

/** The UP Docs origin this environment's settings point at, or null when it is not set up. */
export function useDocsCloudBaseUrl(environmentId: EnvironmentId | null): string | null {
  return useDocsCloudSetup(environmentId) ?? null;
}

export function openDocsCloudInPanel(
  threadRef: ScopedThreadRef,
  path: string,
  options: { readonly maximized: boolean },
) {
  const panels = useRightPanelStore.getState();
  panels.open(threadRef, "docs");
  panels.selectDocsCloud(threadRef, path);
  if (options.maximized) panels.setMaximized(threadRef, true);
}

/** Opens one of the project's markdown files, such as `docs/plan.md`, inside Docs Cloud. */
export function openLocalDocInPanel(
  threadRef: ScopedThreadRef,
  docPath: string,
  options: { readonly maximized: boolean },
) {
  openDocsCloudInPanel(threadRef, localDocAppPath(docPath), options);
}
