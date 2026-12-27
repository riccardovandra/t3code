import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { lazy, Suspense, useLayoutEffect } from "react";

import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import type { DraftId } from "~/composerDraftStore";
import { commsLocation, type RightPanelSurface, useRightPanelStore } from "~/rightPanelStore";

import { UP_COMMS_SURFACE_ID, useUpCommsHostStore } from "./upCommsHostStore";
import { useUpCommsSetup } from "./useCommsSources";

const CommsPanel = lazy(() =>
  import("./CommsPanel").then((module) => ({ default: module.CommsPanel })),
);

interface CommsSurfaceProps {
  readonly surface: Extract<RightPanelSurface, { kind: "comms" }>;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly projectId: ProjectId | null;
  /** Whether the right panel is open, so the frame shows here. */
  readonly visible: boolean;
}

/** UP Comms when the environment has its address, else the built-in Comms panel. */
export function CommsSurfaceContent(props: CommsSurfaceProps) {
  const baseUrl = useUpCommsSetup(props.environmentId);
  const { surface, threadRef } = props;
  if (baseUrl === undefined) return null;
  if (baseUrl !== null) return <UpCommsSlot {...props} baseUrl={baseUrl} />;
  return (
    <Suspense fallback={null}>
      <CommsPanel
        key={scopedThreadKey(threadRef)}
        environmentId={props.environmentId}
        projectId={props.projectId}
        composerDraftTarget={props.composerDraftTarget}
        location={commsLocation(surface)}
        onNavigate={(location) => useRightPanelStore.getState().selectComms(threadRef, location)}
      />
    </Suspense>
  );
}

/** Where UP Comms shows in this thread's panel. The frame itself lives in UpCommsHost. */
function UpCommsSlot(props: CommsSurfaceProps & { readonly baseUrl: string }) {
  const { baseUrl, threadRef, composerDraftTarget, projectId, visible } = props;
  const { path } = props.surface;
  const show = useUpCommsHostStore((state) => state.show);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands this thread's panel to the host that keeps the frame loaded across threads
  useLayoutEffect(() => {
    show({ baseUrl, threadRef, composerDraftTarget, projectId, path });
  }, [show, baseUrl, threadRef, composerDraftTarget, projectId, path]);
  return (
    <BrowserSurfaceSlot
      tabId={UP_COMMS_SURFACE_ID}
      visible={visible}
      className="flex min-h-0 min-w-0 flex-1"
    />
  );
}
