import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { type EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import type { ThreadRightPanelState } from "~/rightPanelStore";

import { threadKeepsDocsCloud, useDocsCloudHostStore } from "./docsCloudHostStore";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

const panelState = (kinds: ReadonlyArray<"docs" | "diff">): ThreadRightPanelState => ({
  isOpen: false,
  activeSurfaceId: null,
  surfaces: kinds.map((kind) => (kind === "docs" ? { id: "docs", kind } : { id: "diff", kind })),
});

describe("threadKeepsDocsCloud", () => {
  it("keeps the frame while the thread it came from has a Docs tab, open or not", () => {
    const byThreadKey = {
      [scopedThreadKey(refA)]: panelState(["diff", "docs"]),
      [scopedThreadKey(refB)]: panelState(["diff"]),
    };
    expect(threadKeepsDocsCloud(byThreadKey, refA)).toBe(true);
    // The Docs tab closed in that thread: the frame may go.
    expect(threadKeepsDocsCloud(byThreadKey, refB)).toBe(false);
    expect(threadKeepsDocsCloud({}, refA)).toBe(false);
  });
});

describe("useDocsCloudHostStore", () => {
  beforeEach(() => useDocsCloudHostStore.getState().drop());

  it("holds the last thread's panel until dropped", () => {
    const panel = {
      baseUrl: "https://docs.example.com",
      threadRef: refA,
      composerDraftTarget: refA,
      projectId: null,
      workspaceRoot: undefined,
      path: "/designs/d1",
    };
    useDocsCloudHostStore.getState().show(panel);
    expect(useDocsCloudHostStore.getState().panel).toBe(panel);
    const next = { ...panel, threadRef: refB, composerDraftTarget: refB, path: "/" };
    useDocsCloudHostStore.getState().show(next);
    expect(useDocsCloudHostStore.getState().panel).toBe(next);
    useDocsCloudHostStore.getState().drop();
    expect(useDocsCloudHostStore.getState().panel).toBeNull();
  });
});
