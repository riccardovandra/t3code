import { AuthProvidersManageScope } from "@t3tools/contracts/auth";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Link } from "@tanstack/react-router";
import { T } from "gt-react";
import { useLayoutEffect } from "react";

import type { DraftId } from "~/composerDraftStore";
import type { RightPanelSurface } from "~/rightPanelStore";
import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import { useEnvironmentScope } from "~/state/session";

import { Button } from "../ui/button";
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "../ui/empty";
import { useDocsCloudSetup } from "./docsCloud";
import { DOCS_CLOUD_SURFACE_ID, useDocsCloudHostStore } from "./docsCloudHostStore";

/** Docs Cloud, with the project's markdown files inside it, or how to connect it. */
export function DocsSurfaceContent(props: {
  readonly surface: Extract<RightPanelSurface, { kind: "docs" }>;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly projectId: ProjectId | null;
  readonly workspaceRoot: string | undefined;
  /** Whether the right panel is open, so the frame shows here. */
  readonly visible: boolean;
}) {
  const baseUrl = useDocsCloudSetup(props.environmentId);
  if (baseUrl === undefined) return null;
  if (baseUrl === null) return <ConnectDocsCloud environmentId={props.environmentId} />;
  return <DocsCloudSlot {...props} baseUrl={baseUrl} />;
}

/**
 * Where Docs Cloud shows in this thread's panel. The frame itself lives in
 * DocsCloudHost, positioned over this slot, so leaving the thread or the tab
 * hides it without unloading it.
 */
function DocsCloudSlot(props: Parameters<typeof DocsSurfaceContent>[0] & { baseUrl: string }) {
  const { baseUrl, threadRef, composerDraftTarget, projectId, workspaceRoot, visible } = props;
  const path = props.surface.cloudPath;
  const show = useDocsCloudHostStore((state) => state.show);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hands this thread's panel to the host that keeps the frame loaded across threads
  useLayoutEffect(() => {
    show({ baseUrl, threadRef, composerDraftTarget, projectId, workspaceRoot, path });
  }, [show, baseUrl, threadRef, composerDraftTarget, projectId, workspaceRoot, path]);
  return (
    <BrowserSurfaceSlot
      tabId={DOCS_CLOUD_SURFACE_ID}
      visible={visible}
      className="flex min-h-0 min-w-0 flex-1"
    />
  );
}

function ConnectDocsCloud(props: { readonly environmentId: EnvironmentId }) {
  // Connecting saves an MCP server to settings.json, which needs providers authority.
  const canConnect = useEnvironmentScope(props.environmentId, AuthProvidersManageScope);
  return (
    <Empty className="flex-1">
      <EmptyHeader>
        <EmptyTitle>
          <T>Connect Docs Cloud</T>
        </EmptyTitle>
        <EmptyDescription>
          {canConnect ? (
            <T>
              Docs opens in Docs Cloud, with this project's markdown files beside your docs. Connect
              it to read, edit and comment on them here.
            </T>
          ) : (
            <T>
              Docs opens in Docs Cloud, which this environment has not connected. Ask its owner to
              connect it in Settings.
            </T>
          )}
        </EmptyDescription>
      </EmptyHeader>
      {canConnect ? (
        <EmptyContent>
          <Button
            size="sm"
            render={
              <Link
                to="/settings/up-extensions"
                search={{ machine: props.environmentId }}
                hash="up-docs"
              />
            }
          >
            <T>Open UP Extensions</T>
          </Button>
        </EmptyContent>
      ) : null}
    </Empty>
  );
}
