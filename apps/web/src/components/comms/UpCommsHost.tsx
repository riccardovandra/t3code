import { lazy } from "react";

import { useRightPanelStore } from "~/rightPanelStore";

import { EmbeddedAppHost } from "../EmbeddedAppHost";
import { threadKeepsUpComms, UP_COMMS_SURFACE_ID, useUpCommsHostStore } from "./upCommsHostStore";
import { useUpCommsSetup } from "./useCommsSources";

const UpCommsPanel = lazy(() =>
  import("./UpCommsPanel").then((module) => ({ default: module.UpCommsPanel })),
);

/**
 * UP Comms' frame, kept loaded while its panel is out of view, so a reply being written survives.
 * It unloads when the Comms tab of the thread it came from closes, or its address changes.
 */
export function UpCommsHost() {
  const panel = useUpCommsHostStore((state) => state.panel);
  const drop = useUpCommsHostStore((state) => state.drop);
  const hasTab = useRightPanelStore((state) =>
    panel === null ? false : threadKeepsUpComms(state.byThreadKey, panel.threadRef),
  );
  const setup = useUpCommsSetup(panel?.threadRef.environmentId ?? null);
  if (panel === null) return null;
  const addressKept = setup === undefined || setup === panel.baseUrl;
  return (
    <EmbeddedAppHost surfaceId={UP_COMMS_SURFACE_ID} kept={hasTab && addressKept} onDrop={drop}>
      <UpCommsPanel key={panel.baseUrl} {...panel} />
    </EmbeddedAppHost>
  );
}
