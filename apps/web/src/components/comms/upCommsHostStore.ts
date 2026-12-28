import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { create } from "zustand";

import type { DraftId } from "~/composerDraftStore";
import type { ThreadRightPanelState } from "~/rightPanelStore";

/** The browser surface id UP Comms' slot and host share (see BrowserSurfaceSlot). */
export const UP_COMMS_SURFACE_ID = "up-comms";

/** What the Comms tab shows, from the thread whose panel showed it last. */
export interface UpCommsPanelProps {
  /** UP Comms' origin. */
  readonly baseUrl: string;
  readonly threadRef: ScopedThreadRef;
  /** The composer draft that "Add to composer" appends to. */
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  /** The project "New thread" drafts in. */
  readonly projectId: ProjectId | null;
  readonly path: string | undefined;
}

interface UpCommsHostState {
  /** The panel the host keeps loaded; null until a thread first shows UP Comms. */
  readonly panel: UpCommsPanelProps | null;
  readonly show: (panel: UpCommsPanelProps) => void;
  readonly drop: () => void;
}

/** Outside the thread view, so switching threads or tabs hides the frame instead of reloading it. */
export const useUpCommsHostStore = create<UpCommsHostState>()((set) => ({
  panel: null,
  show: (panel) => set({ panel }),
  drop: () => set({ panel: null }),
}));

/** Whether the thread the panel came from still has a Comms tab; closing it lets the frame go. */
export const threadKeepsUpComms = (
  byThreadKey: Readonly<Record<string, ThreadRightPanelState>>,
  threadRef: ScopedThreadRef,
): boolean =>
  byThreadKey[scopedThreadKey(threadRef)]?.surfaces.some((surface) => surface.kind === "comms") ??
  false;
