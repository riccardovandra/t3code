import { type ReactNode, Suspense, useEffect } from "react";
import { useShallow } from "zustand/react/shallow";

import { useBrowserSurfaceStore } from "~/browser/browserSurfaceStore";

/**
 * Where an app framed in the right panel (Docs Cloud, UP Comms) lives: outside the thread view,
 * over the visible BrowserSurfaceSlot with its `surfaceId`, and hidden but loaded while none is
 * shown. Moving or remounting an iframe reloads it, so it must never sit inside the panel itself.
 */
export function EmbeddedAppHost(props: {
  readonly surfaceId: string;
  /** False once nothing needs the frame any more; it unloads when no slot shows it. */
  readonly kept: boolean;
  readonly onDrop: () => void;
  readonly children: ReactNode;
}) {
  const { surfaceId, kept, onDrop } = props;
  const presentation = useBrowserSurfaceStore(
    useShallow((state) => {
      const current = state.byTabId[surfaceId];
      return {
        rect: current?.rect ?? null,
        visible: current?.visible ?? false,
        zIndex: current?.zIndex ?? 30,
      };
    }),
  );
  const { rect } = presentation;
  const shown = presentation.visible && rect !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- unloads the frame once no thread has a tab for it
  useEffect(() => {
    if (!kept && !shown) onDrop();
  }, [kept, shown, onDrop]);

  return (
    <div
      className="fixed flex flex-col overflow-hidden"
      {...{ [`data-${surfaceId}-host`]: true }}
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
      <Suspense fallback={null}>{props.children}</Suspense>
    </div>
  );
}
