import "~/index.css";

import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { act, render } from "../../../test/render";
import { BrowserSurfaceSlot } from "~/browser/BrowserSurfaceSlot";
import { useRightPanelStore } from "~/rightPanelStore";

import { DocsCloudHost } from "./DocsCloudHost";
import { DOCS_CLOUD_SURFACE_ID, useDocsCloudHostStore } from "./docsCloudHostStore";

// The real panel talks to an environment; the host only decides where its frame lives.
vi.mock("./DocsCloudPanel", () => ({
  DocsCloudPanel: (props: { readonly path: string | undefined }) => (
    <iframe title="Docs Cloud" data-path={props.path} />
  ),
}));

const threadRef = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));

function setDocsTab(open: boolean) {
  useRightPanelStore.setState((state) => ({
    byThreadKey: {
      ...state.byThreadKey,
      [scopedThreadKey(threadRef)]: {
        isOpen: open,
        activeSurfaceId: open ? "docs" : null,
        surfaces: open ? [{ id: "docs", kind: "docs" }] : [],
      },
    },
  }));
}

/** The thread view with or without its Docs slot; the host stays where it is, as in the layout. */
const ui = (withSlot: boolean) => (
  <>
    {withSlot ? (
      <BrowserSurfaceSlot tabId={DOCS_CLOUD_SURFACE_ID} visible className="h-40 w-60" />
    ) : null}
    <DocsCloudHost />
  </>
);

it("keeps the Docs Cloud frame loaded while its panel is out of view, until its Docs tab closes", async () => {
  setDocsTab(true);
  useDocsCloudHostStore.getState().show({
    baseUrl: "https://docs.example.com",
    threadRef,
    composerDraftTarget: threadRef,
    projectId: null,
    workspaceRoot: undefined,
    path: "/designs/d1",
  });
  await using screen = await render(ui(true));
  const host = () => document.querySelector<HTMLElement>("[data-docs-cloud-host]");
  await vi.waitFor(() => expect(host()?.querySelector("iframe")).not.toBeNull());
  const frame = host()!.querySelector("iframe");
  expect(host()!.style.visibility).toBe("visible");
  expect(host()!.style.width).toBe("240px");

  // Another thread or panel tab: the slot goes, the frame stays, hidden.
  await screen.rerender(ui(false));
  await vi.waitFor(() => expect(host()!.style.visibility).toBe("hidden"));
  expect(host()!.querySelector("iframe")).toBe(frame);
  expect(host()!.inert).toBe(true);

  // Back to it: the same frame shows again, never reloaded.
  await screen.rerender(ui(true));
  await vi.waitFor(() => expect(host()!.style.visibility).toBe("visible"));
  expect(host()!.querySelector("iframe")).toBe(frame);

  // The Docs tab closed in its thread, with no slot shown: the frame unloads.
  await screen.rerender(ui(false));
  await act(() => setDocsTab(false));
  await vi.waitFor(() => expect(host()).toBeNull());
  expect(useDocsCloudHostStore.getState().panel).toBeNull();
});
