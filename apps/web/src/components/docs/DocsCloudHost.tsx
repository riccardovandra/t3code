import { lazy, Suspense, useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";
import { useRightPanelStore } from "~/rightPanelStore";

import {
  DOCS_CLOUD_SURFACE_ID,
  threadKeepsDocsCloud,
  useDocsCloudHostStore,
} from "./docsCloudHostStore";

const DocsCloudPanel = lazy(() =>
  import("./DocsCloudPanel").then((module) => ({ default: module.DocsCloudPanel })),
);

/**
 * Docs Cloud's frame, over the visible DocsCloudSlot, and hidden but loaded while none is
 * shown, so a design open in it keeps its agent connection while the user is elsewhere.
 * Closing the Docs tab of the thread it came from unloads it.
 */
export function DocsCloudHost() {
  const panel = useDocsCloudHostStore((state) => state.panel);
  const drop = useDocsCloudHostStore((state) => state.drop);
  const presentation = useBrowserSurfaceStore(
    useShallow((state) => {
      const current = state.byTabId[DOCS_CLOUD_SURFACE_ID];
      return {
        rect: current?.rect ?? null,
        visible: current?.visible ?? false,
        zIndex: current?.zIndex ?? 30,
      };
    }),
  );
  const kept = useRightPanelStore((state) =>
    panel === null ? false : threadKeepsDocsCloud(state.byThreadKey, panel.threadRef),
  );
  const shown = presentation.visible && presentation.rect !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unloads the frame once no thread has a Docs tab for it
  useEffect(() => {
    if (panel !== null && !kept && !shown) drop();
  }, [panel, kept, shown, drop]);

  if (panel === null) return null;
  const { rect } = presentation;
  return (
    <div
      className="fixed flex flex-col overflow-hidden"
      data-docs-cloud-host=""
      // Hidden, it keeps its last size so the app inside does not lay out again.
      style={{
        left: rect?.x ?? 0,
        top: rect?.y ?? 0,
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
        zIndex: shown ? presentation.zIndex : -1,
        visibility: shown ? "visible" : "hidden",
        pointerEvents: shown ? "auto" : "none",
      }}
      aria-hidden={shown ? undefined : true}
      inert={!shown}
    >
      <Suspense fallback={null}>
        <DocsCloudPanel key={panel.baseUrl} {...panel} />
      </Suspense>
    </div>
  );
}
