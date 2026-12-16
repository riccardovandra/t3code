import { lazy } from "react";

import { useRightPanelStore } from "~/rightPanelStore";

import { EmbeddedAppHost } from "../EmbeddedAppHost";
import {
  DOCS_CLOUD_SURFACE_ID,
  threadKeepsDocsCloud,
  useDocsCloudHostStore,
} from "./docsCloudHostStore";

const DocsCloudPanel = lazy(() =>
  import("./DocsCloudPanel").then((module) => ({ default: module.DocsCloudPanel })),
);

/**
 * Docs Cloud's frame, kept loaded while its panel is out of view, so a design open in it keeps
 * its agent connection while the user is elsewhere. Closing the Docs tab of the thread it came
 * from unloads it.
 */
export function DocsCloudHost() {
  const panel = useDocsCloudHostStore((state) => state.panel);
  const drop = useDocsCloudHostStore((state) => state.drop);
  const kept = useRightPanelStore((state) =>
    panel === null ? false : threadKeepsDocsCloud(state.byThreadKey, panel.threadRef),
  );
  if (panel === null) return null;
  return (
    <EmbeddedAppHost surfaceId={DOCS_CLOUD_SURFACE_ID} kept={kept} onDrop={drop}>
      <DocsCloudPanel key={panel.baseUrl} {...panel} />
    </EmbeddedAppHost>
  );
}
