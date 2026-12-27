import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import type { DraftId } from "~/composerDraftStore";
import type { ThreadRightPanelState } from "~/rightPanelStore";

/** The browser surface id Docs Cloud's slot and host share (see BrowserSurfaceSlot). */
export const DOCS_CLOUD_SURFACE_ID = "docs-cloud";

/** What the Docs panel shows, from the thread whose panel showed it last. */
export interface DocsCloudPanelProps {
  readonly baseUrl: string;
  readonly threadRef: ScopedThreadRef;
  /** The composer draft that "Add to chat" puts comments in. */
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly projectId: ProjectId | null;
  /** The thread's checkout; with a project, Docs Cloud can open its files under docs/. */
  readonly workspaceRoot: string | undefined;
  readonly path: string | undefined;
}

interface DocsCloudHostState {
  /** The panel the host keeps loaded; null until a thread first shows Docs Cloud. */
  readonly panel: DocsCloudPanelProps | null;
  readonly show: (panel: DocsCloudPanelProps) => void;
  readonly drop: () => void;
}

/**
 * Docs Cloud's frame lives in one host outside the thread view, so switching
 * threads or panel tabs hides it instead of unloading it: a design open in it
 * keeps its editor, and with it the agent's connection to that editor.
 */
export const useDocsCloudHostStore = create<DocsCloudHostState>()((set) => ({
  panel: null,
  show: (panel) => set({ panel }),
  drop: () => set({ panel: null }),
}));

/** Whether the thread the panel came from still has a Docs tab; closing it lets the frame go. */
export function threadKeepsDocsCloud(
  byThreadKey: Readonly<Record<string, ThreadRightPanelState>>,
  threadRef: ScopedThreadRef,
): boolean {
  const state = byThreadKey[scopedThreadKey(threadRef)];
  return state?.surfaces.some((surface) => surface.kind === "docs") ?? false;
}
