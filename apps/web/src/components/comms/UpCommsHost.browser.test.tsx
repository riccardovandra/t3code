import "~/index.css";

import { RegistryContext } from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, fakeTimers, render } from "../../../test/render";
import { useComposerDraftStore } from "~/composerDraftStore";
import { selectThreadRightPanelState, useRightPanelStore } from "~/rightPanelStore";
import { serverEnvironment } from "~/state/server";

import { CommsSurfaceContent } from "./CommsSurfaceContent";
import { UpCommsHost } from "./UpCommsHost";
import { useUpCommsHostStore } from "./upCommsHostStore";

const environmentId = "env-1" as EnvironmentId;
const refA = scopeThreadRef(environmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef(environmentId, ThreadId.make("thread-B"));
const projectId = ProjectId.make("project-1");

// The frame's page is any file of this origin. The test speaks for it from inside its window,
// so messages arrive with the frame's real source and origin.
const FRAME_PATH = "/favicon-32x32.png";

const registryWith = (upCommsUrl: string | null) =>
  AtomRegistry.make({
    initialValues: [
      Atom.initialValue(serverEnvironment.upCommsSetupAtom(environmentId), upCommsUrl),
    ],
  });

function Tab(props: { readonly threadRef: typeof refA; readonly projectId: ProjectId | null }) {
  const surface = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, props.threadRef).surfaces.find(
      (entry) => entry.kind === "comms",
    ),
  );
  return surface ? (
    <div className="flex h-96 w-96">
      <CommsSurfaceContent
        surface={surface}
        environmentId={environmentId}
        threadRef={props.threadRef}
        composerDraftTarget={props.threadRef}
        projectId={props.projectId}
        visible
      />
    </div>
  ) : null;
}

/** The thread whose Comms tab shows, or none, beside the host that the layout keeps mounted. */
const ui = (
  registry: AtomRegistry.AtomRegistry,
  shown: typeof refA | null,
  project: ProjectId | null = projectId,
) => (
  <RegistryContext.Provider value={registry}>
    {shown ? <Tab key={shown.threadId} threadRef={shown} projectId={project} /> : null}
    <UpCommsHost />
  </RegistryContext.Provider>
);

const frameElement = () => document.querySelector<HTMLIFrameElement>("[data-up-comms-host] iframe");
const pathOf = (ref: typeof refA) => {
  const surface = selectThreadRightPanelState(
    useRightPanelStore.getState().byThreadKey,
    ref,
  ).surfaces.find((entry) => entry.kind === "comms");
  return surface?.kind === "comms" ? surface.path : undefined;
};
const promptOf = (ref: typeof refA) =>
  useComposerDraftStore.getState().getComposerDraft(ref)?.prompt;

/** Records what every frame page hears, from before the host greets it. */
function setup(paths: { readonly a?: string; readonly b?: string } = {}) {
  useUpCommsHostStore.getState().drop();
  useComposerDraftStore.setState(useComposerDraftStore.getInitialState(), true);
  const tab = (path: string | undefined) => ({
    isOpen: true,
    activeSurfaceId: "comms",
    surfaces: [{ id: "comms" as const, kind: "comms" as const, ...(path ? { path } : {}) }],
  });
  useRightPanelStore.setState({
    byThreadKey: {
      [scopedThreadKey(refA)]: tab(paths.a ?? FRAME_PATH),
      [scopedThreadKey(refB)]: tab(paths.b ?? FRAME_PATH),
    },
    lastCommsLocation: {},
  });
  const heard: Array<Record<string, unknown>> = [];
  const onLoad = (event: Event) => {
    if (event.target !== frameElement()) return;
    frameElement()!.contentWindow!.addEventListener("message", ({ data }) => heard.push(data));
  };
  document.addEventListener("load", onLoad, true);
  return {
    heard,
    ofType: (type: string) => heard.filter((message) => message.type === `up-comms:${type}`),
    say: (message: object) =>
      (frameElement()!.contentWindow as unknown as { eval: (code: string) => void }).eval(
        `parent.postMessage(${JSON.stringify(message)}, "*")`,
      ),
    [Symbol.dispose]: () => document.removeEventListener("load", onLoad, true),
  };
}

const location = (path: string) => ({
  type: "up-comms:location",
  path,
  sourceId: null,
  conversationId: null,
  protocolVersion: 1,
});
const handoff = (requestId: string, target: string) => ({
  type: "up-comms:send-to-agent",
  requestId,
  target,
  sourceName: "me@example.com",
  sourceKind: "gmail",
  conversationName: "Plans",
  inThread: false,
  permalink: null,
  messages: [{ id: "m", author: "Dana", text: "Hi", time: "2026-12-04T10:00:00.000Z" }],
  text: "> **Dana**\n> Hi",
});

describe("UP Comms in the Comms tab", () => {
  it("greets the frame, keeps it loaded across tabs and threads, and restores each tab's place", async () => {
    using peer = setup({ b: "/s/all" });
    const registry = registryWith(window.location.origin);
    await using screen = await render(ui(registry, refA));
    await vi.waitFor(() => expect(peer.ofType("theme").length).toBeGreaterThan(0));
    expect(peer.heard[0]).toEqual({
      type: "up-comms:hello",
      features: ["send-to-agent"],
      protocolVersion: 1,
    });
    expect(peer.ofType("theme")[0]).toMatchObject({
      colors: { canvas: expect.stringMatching(/^#/) },
    });
    const frame = frameElement()!;

    // It opened at the saved path, and then follows the app.
    peer.say(location(FRAME_PATH));
    peer.say(location("/s/all/gmail%3A1/t1"));
    await vi.waitFor(() => expect(pathOf(refA)).toBe("/s/all/gmail%3A1/t1"));
    expect(peer.ofType("navigate")).toEqual([]);

    // Another panel tab, then back: the same frame, not told to go anywhere.
    await screen.rerender(ui(registry, null));
    await vi.waitFor(() => expect(frame.closest<HTMLElement>("[inert]")).not.toBeNull());
    await screen.rerender(ui(registry, refA));
    expect(frameElement()).toBe(frame);
    expect(peer.ofType("navigate")).toEqual([]);

    // Another thread's Comms tab moves the same frame to where that tab was.
    await screen.rerender(ui(registry, refB));
    await vi.waitFor(() =>
      expect(peer.ofType("navigate")).toEqual([{ type: "up-comms:navigate", path: "/s/all" }]),
    );
    expect(frameElement()).toBe(frame);
    expect(pathOf(refA)).toBe("/s/all/gmail%3A1/t1");
    expect(peer.ofType("hello")).toHaveLength(1);
  });

  it("sends a tab back to its place when the frame loads somewhere else", async () => {
    using peer = setup();
    await using _screen = await render(ui(registryWith(window.location.origin), refA));
    await vi.waitFor(() => expect(peer.ofType("hello")).toHaveLength(1));
    peer.say(location("/"));
    await vi.waitFor(() =>
      expect(peer.ofType("navigate")).toEqual([{ type: "up-comms:navigate", path: FRAME_PATH }]),
    );
    expect(pathOf(refA)).toBe(FRAME_PATH);
  });

  it("ignores messages from another origin or another frame", async () => {
    using peer = setup();
    await using _screen = await render(ui(registryWith(window.location.origin), refA));
    await vi.waitFor(() => expect(peer.ofType("hello")).toHaveLength(1));
    for (const [origin, source] of [
      ["https://evil.example", frameElement()!.contentWindow],
      [window.location.origin, window],
    ] as const) {
      for (const data of [location("/evil"), handoff("evil", "composer")]) {
        window.dispatchEvent(new MessageEvent("message", { data, origin, source }));
      }
    }
    // A real message after them proves the bad ones were handled first.
    peer.say(location(FRAME_PATH));
    peer.say(location("/s/all"));
    await vi.waitFor(() => expect(pathOf(refA)).toBe("/s/all"));
    expect(promptOf(refA)).toBeUndefined();
    expect(peer.ofType("sent-to-agent")).toEqual([]);
  });

  it("puts a hand-off in the composer or a new draft, never sent, and answers every one", async () => {
    using peer = setup();
    useComposerDraftStore.getState().setPrompt(refA, "My own words");
    const registry = registryWith(window.location.origin);
    await using screen = await render(ui(registry, refA));
    await vi.waitFor(() => expect(peer.ofType("hello")).toHaveLength(1));
    const answer = (requestId: string) =>
      vi.waitFor(() => {
        const found = peer.ofType("sent-to-agent").find((sent) => sent.requestId === requestId);
        expect(found).toBeDefined();
        return found!.error;
      });

    peer.say(handoff("composer", "composer"));
    expect(await answer("composer")).toBeNull();
    expect(promptOf(refA)).toBe("My own words\n\n> **Dana**\n> Hi\n");

    peer.say(handoff("thread", "new-thread"));
    expect(await answer("thread")).toBeNull();
    const drafts = Object.values(useComposerDraftStore.getState().draftsByThreadKey);
    expect(drafts.map((draft) => draft?.prompt)).toContain("> **Dana**\n> Hi\n");
    expect(promptOf(refA)).toBe("My own words\n\n> **Dana**\n> Hi\n");

    peer.say(handoff("unknown", "send-now"));
    expect(await answer("unknown")).toContain("could not read");

    await screen.rerender(ui(registry, refA, null));
    peer.say(handoff("no-project", "new-thread"));
    expect(await answer("no-project")).toBe("Open a project thread to start a new one.");
  });

  it("says so when the page that loaded is not UP Comms", async () => {
    using peer = setup();
    await using screen = await render(ui(registryWith(window.location.origin), refA));
    await vi.waitFor(() => expect(peer.ofType("hello")).toHaveLength(1));
    peer.say(location(FRAME_PATH));
    await vi.waitFor(() => expect(frameElement()!.inert).toBe(false));
    using _timers = fakeTimers();
    frameElement()!.contentWindow!.location.reload();
    await vi.waitFor(() => expect(peer.ofType("hello")).toHaveLength(2));
    await act(() => vi.advanceTimersByTime(5_000));
    await expect.element(screen.getByText("UP Comms cannot open here")).toBeVisible();
    await expect.element(screen.getByRole("link", { name: "Change address" })).toBeVisible();

    // Slow is not failed: an answer that comes late still opens it.
    peer.say(location(FRAME_PATH));
    await vi.waitFor(() => expect(frameElement()!.inert).toBe(false));
    expect(screen.getByText("UP Comms cannot open here").query()).toBeNull();
  });

  it("keeps the built-in panel without an address, and unloads the frame when it is cleared", async () => {
    using peer = setup();
    await using screen = await render(ui(registryWith(window.location.origin), refA));
    await vi.waitFor(() => expect(peer.ofType("hello")).toHaveLength(1));
    await screen.rerender(ui(registryWith(null), refA));
    await expect.element(screen.getByRole("region", { name: "Comms", exact: true })).toBeVisible();
    await vi.waitFor(() => expect(frameElement()).toBeNull());
    expect(useUpCommsHostStore.getState().panel).toBeNull();
  });
});
