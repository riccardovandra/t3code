import type { McpServerConfig } from "@t3tools/contracts/agentTools";
import { compactDynamicToolOutput } from "@t3tools/shared/toolOutput";
import { describe, expect, it } from "vite-plus/test";

import {
  DOCS_CLOUD_DIAGRAM_COMMENTS_FEATURE,
  DOCS_CLOUD_DISCONNECT_PATCH,
  docsCloudBaseUrl,
  docsCloudConfig,
  docsCloudPath,
  docsCloudSettingsPatch,
  docsCloudToolEvent,
  docsCloudWorkBrief,
  isDocsCloudDiagramComment,
  parseDocsCloudFrameRequest,
} from "./docsCloud.ts";

const BASE = "https://docs.example.com";
/** As a client reads it: the token redacted, its value in the server's secret store. */
const storedToken = { name: "Authorization", value: "", sensitive: true, valueRedacted: true };

function server(enabled = true): McpServerConfig {
  return {
    enabled,
    transport: { type: "http", url: `${BASE}/mcp`, headers: [storedToken] },
  };
}

const tab = {
  tabId: "tab-2",
  title: "Risks",
  parentTabId: null,
  position: 1,
  version: 1,
  url: `${BASE}/d/doc-1/tab-2`,
};
const mcpResult = (value: unknown) => ({
  content: [{ type: "text", text: JSON.stringify(value) }],
});

describe("docsCloudConfig", () => {
  it("reads the app origin from the settings server named docs-cloud", () => {
    expect(docsCloudConfig({ "docs-cloud": server() })).toEqual({
      baseUrl: BASE,
      enabled: true,
      hasToken: true,
    });
    expect(docsCloudConfig({ notion: server() })).toBeNull();
    expect(docsCloudConfig({})).toBeNull();
    expect(docsCloudConfig(undefined)).toBeNull();
  });
});

describe("docsCloudBaseUrl", () => {
  it("is null while the server is disabled", () => {
    expect(docsCloudBaseUrl({ "docs-cloud": server() })).toBe(BASE);
    expect(docsCloudBaseUrl({ "docs-cloud": server(false) })).toBeNull();
    expect(docsCloudBaseUrl({})).toBeNull();
  });
});

describe("docsCloudSettingsPatch", () => {
  it("saves the MCP endpoint with the token as a sensitive bearer header", () => {
    expect(
      docsCloudSettingsPatch({
        baseUrl: `${BASE}/library/`,
        token: " dct_abc ",
        existing: undefined,
      }),
    ).toEqual({
      ok: true,
      patch: {
        mcpServers: {
          "docs-cloud": {
            enabled: true,
            transport: {
              type: "http",
              url: `${BASE}/mcp`,
              headers: [{ name: "Authorization", value: "Bearer dct_abc", sensitive: true }],
            },
          },
        },
      },
    });
    expect(
      docsCloudSettingsPatch({ baseUrl: BASE, token: "Bearer dct_abc", existing: undefined }),
    ).toMatchObject({
      ok: true,
      patch: {
        mcpServers: { "docs-cloud": { transport: { headers: [{ value: "Bearer dct_abc" }] } } },
      },
    });
  });

  it("keeps the stored token and other headers when saved without a token", () => {
    const existing = server(false);
    const withExtra: McpServerConfig = {
      ...existing,
      transport: {
        type: "http",
        url: `${BASE}/mcp`,
        headers: [{ name: "X-Team", value: "ops", sensitive: false }, storedToken],
      },
    };
    expect(docsCloudSettingsPatch({ baseUrl: BASE, token: "", existing: withExtra })).toEqual({
      ok: true,
      patch: {
        mcpServers: {
          "docs-cloud": {
            enabled: true,
            transport: {
              type: "http",
              url: `${BASE}/mcp`,
              headers: [{ name: "X-Team", value: "ops", sensitive: false }, storedToken],
            },
          },
        },
      },
    });
  });

  it("drops the old origin's headers when the address moves", () => {
    const withExtra: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: `${BASE}/mcp`,
        headers: [{ name: "X-Team", value: "", sensitive: true, valueRedacted: true }, storedToken],
      },
    };
    const moved = docsCloudSettingsPatch({
      baseUrl: "https://other.example.com",
      token: "dct_new",
      existing: withExtra,
    });
    expect(moved.ok && moved.patch.mcpServers?.["docs-cloud"]?.transport).toEqual({
      type: "http",
      url: "https://other.example.com/mcp",
      headers: [{ name: "Authorization", value: "Bearer dct_new", sensitive: true }],
    });
  });

  it("needs a URL, and a token the first time", () => {
    expect(docsCloudSettingsPatch({ baseUrl: "docs", token: "t", existing: undefined })).toEqual({
      ok: false,
      error: "url",
    });
    expect(docsCloudSettingsPatch({ baseUrl: BASE, token: " ", existing: undefined })).toEqual({
      ok: false,
      error: "token",
    });
    const emptyHeader: McpServerConfig = {
      enabled: true,
      transport: {
        type: "http",
        url: `${BASE}/mcp`,
        headers: [{ name: "Authorization", value: "", sensitive: true }],
      },
    };
    expect(docsCloudSettingsPatch({ baseUrl: BASE, token: "", existing: emptyHeader })).toEqual({
      ok: false,
      error: "token",
    });
    // The saved token stays with the origin it was saved for.
    expect(
      docsCloudSettingsPatch({
        baseUrl: "https://other.example.com",
        token: "",
        existing: server(),
      }),
    ).toEqual({ ok: false, error: "token" });
  });

  it("disconnects by removing the server", () => {
    expect(DOCS_CLOUD_DISCONNECT_PATCH).toEqual({ mcpServers: { "docs-cloud": null } });
  });
});

describe("docsCloudPath", () => {
  it("only maps URLs on the configured origin", () => {
    expect(docsCloudPath(`${BASE}/d/doc-1/tab-2`, BASE)).toBe("/d/doc-1/tab-2");
    expect(docsCloudPath("https://evil.example.com/d/doc-1/tab-2", BASE)).toBeNull();
    expect(docsCloudPath("not a url", BASE)).toBeNull();
  });
});

describe("docsCloudToolEvent", () => {
  const created = mcpResult({ doc: { docId: "doc-1", title: "Launch plan", url: tab.url }, tab });

  it("recognises create_doc and create_tab as each provider names them", () => {
    for (const toolName of [
      "mcp__docs-cloud__create_doc",
      "docs-cloud.create_doc",
      "docs-cloud_create_doc",
      "t3-mcp-1a2b3c4d-docs-cloud_create_doc",
      "t3u-1a2b3c4d-docs-cloud_create_doc",
      "mcp__docs_cloud__create_doc",
      "create_doc",
    ]) {
      expect(
        docsCloudToolEvent({ toolName, status: "completed", output: created }, BASE),
      ).toMatchObject({ kind: "doc-created", path: "/d/doc-1/tab-2" });
    }
    expect(
      docsCloudToolEvent(
        { toolName: "docs-cloud.create_tab", status: "completed", output: mcpResult({ tab }) },
        BASE,
      ),
    ).toEqual({
      kind: "tab-added",
      path: "/d/doc-1/tab-2",
      ref: { url: tab.url, docId: "doc-1", tabId: "tab-2", tabTitle: "Risks" },
    });
  });

  it("reads results the server already compacted for the wire", () => {
    const wire = compactDynamicToolOutput(created);
    for (const toolName of ["docs-cloud.create_doc", "mcp__docs-cloud__create_doc"]) {
      expect(docsCloudToolEvent({ toolName, status: "completed", output: wire }, BASE)).toEqual({
        kind: "doc-created",
        path: "/d/doc-1/tab-2",
        ref: {
          url: tab.url,
          docId: "doc-1",
          tabId: "tab-2",
          tabTitle: "Risks",
          docTitle: "Launch plan",
        },
      });
    }
    expect(
      docsCloudToolEvent(
        {
          toolName: "mcp__docs-cloud__create_tab",
          status: "completed",
          output: compactDynamicToolOutput(mcpResult({ tab })),
        },
        BASE,
      ),
    ).toMatchObject({ kind: "tab-added", path: "/d/doc-1/tab-2" });
  });

  it("ignores other servers, other origins, failures and unfinished calls", () => {
    const call = (patch: Record<string, unknown>) =>
      docsCloudToolEvent(
        { toolName: "mcp__docs-cloud__create_doc", status: "completed", output: created, ...patch },
        BASE,
      );
    expect(call({ toolName: "mcp__notion__create_doc" })).toBeNull();
    expect(call({ toolName: "mcp__docs-cloud__read_doc" })).toBeNull();
    expect(call({ status: "inProgress" })).toBeNull();
    expect(call({ output: { ...created, isError: true } })).toBeNull();
    expect(
      docsCloudToolEvent(
        { toolName: "create_doc", status: "completed", output: created },
        "https://other.example.com",
      ),
    ).toBeNull();
  });
});

describe("parseDocsCloudFrameRequest", () => {
  const startWork = {
    type: "t3-docs:start-work",
    docId: "doc-1",
    tabId: "tab-1",
    title: "Importer plan",
    url: `${BASE}/d/doc-1/tab-1`,
  };
  const addComment = {
    type: "t3-docs:add-comment-to-chat",
    docId: "doc-1",
    tabId: "tab-1",
    docTitle: "Importer plan",
    url: `${BASE}/d/doc-1/tab-1`,
    commentId: "comment-1",
    quote: "phase two",
    body: "Split this",
    anchor: null,
  };

  it("accepts a send-to request for the doc's own page and refuses others", () => {
    const sendTo = {
      type: "t3-docs:send-to",
      requestId: "8b0c4f3e-1d2a-4c5b-9e6f-7a8b9c0d1e2f",
      target: "notion",
      docId: "doc-1",
      title: "Importer plan",
      url: `${BASE}/d/doc-1`,
    };
    expect(parseDocsCloudFrameRequest(sendTo, BASE)).toEqual(sendTo);
    expect(parseDocsCloudFrameRequest({ ...sendTo, target: "gmail" }, BASE)).toBeNull();
    expect(
      parseDocsCloudFrameRequest({ ...sendTo, url: "https://evil.test/d/doc-1" }, BASE),
    ).toBeNull();
    expect(parseDocsCloudFrameRequest({ ...sendTo, requestId: "a b" }, BASE)).toBeNull();
  });

  it("accepts well-formed requests", () => {
    expect(parseDocsCloudFrameRequest(startWork, BASE)).toEqual(startWork);
    expect(
      parseDocsCloudFrameRequest({ ...startWork, tabId: null, url: `${BASE}/d/doc-1` }, BASE),
    ).toMatchObject({ tabId: null });
    expect(parseDocsCloudFrameRequest(addComment, BASE)).toEqual(addComment);
    const cell = { kind: "cell", blockId: "requests", rowId: "r1", colId: "status" };
    expect(parseDocsCloudFrameRequest({ ...addComment, anchor: cell }, BASE)).toEqual({
      ...addComment,
      anchor: cell,
    });
    // A frame that omits the anchor means a passage.
    const { anchor: _anchor, ...withoutAnchor } = addComment;
    expect(parseDocsCloudFrameRequest(withoutAnchor, BASE)).toEqual(addComment);
    expect(
      parseDocsCloudFrameRequest(
        { type: "t3-docs:open-thread", environmentId: "env-1", threadId: "thread-1" },
        BASE,
      ),
    ).toEqual({ type: "t3-docs:open-thread", environmentId: "env-1", threadId: "thread-1" });
    expect(
      parseDocsCloudFrameRequest(
        {
          type: "t3-docs:resolve-threads",
          threads: [{ environmentId: "env-1", threadId: "thread-1" }, { threadId: 3 }],
        },
        BASE,
      ),
    ).toEqual({
      type: "t3-docs:resolve-threads",
      threads: [{ environmentId: "env-1", threadId: "thread-1" }],
    });
  });

  describe("a comment on a diagram", () => {
    // The message exactly as UP Docs sends it to a host that lists the feature.
    const diagramComment = {
      ...addComment,
      docId: "",
      tabId: "",
      docTitle: "Sales flow",
      url: `${BASE}/diagrams/diag-1`,
      quote: "Proposal",
      diagramId: "diag-1",
      diagramTitle: "Sales flow",
      diagramPage: "Flow",
    };

    it("is accepted with its diagram, page and shape label, and no doc", () => {
      const parsed = parseDocsCloudFrameRequest(diagramComment, BASE);
      expect(parsed).toEqual({
        type: "t3-docs:add-comment-to-chat",
        diagramId: "diag-1",
        diagramTitle: "Sales flow",
        page: "Flow",
        url: `${BASE}/diagrams/diag-1`,
        commentId: "comment-1",
        quote: "Proposal",
        body: "Split this",
      });
      expect(isDocsCloudDiagramComment(parsed as never)).toBe(true);
      expect(isDocsCloudDiagramComment(parseDocsCloudFrameRequest(addComment, BASE) as never)).toBe(
        false,
      );
      // No page name, and no doc fields at all.
      const { docId: _d, tabId: _t, ...bare } = { ...diagramComment, diagramPage: null };
      expect(parseDocsCloudFrameRequest(bare, BASE)).toMatchObject({ page: null });
      expect(DOCS_CLOUD_DIAGRAM_COMMENTS_FEATURE).toBe("add-diagram-comment-to-chat");
    });

    it("is refused off the diagram's own page, with a doc, or with a doc anchor", () => {
      for (const url of [
        `https://evil.example.com/diagrams/diag-1`,
        `${BASE}/diagrams/diag-2`,
        `${BASE}/diagrams/diag-1?x=1`,
        `${BASE}/d/doc-1/tab-1`,
      ]) {
        expect(parseDocsCloudFrameRequest({ ...diagramComment, url }, BASE)).toBeNull();
      }
      for (const bad of [
        { docId: "doc-1" },
        { tabId: "tab-1" },
        { diagramId: "../x" },
        { body: " " },
        { diagramPage: 3 },
        { anchor: { kind: "label", blockId: "b", textId: "t" } },
      ]) {
        expect(parseDocsCloudFrameRequest({ ...diagramComment, ...bad }, BASE)).toBeNull();
      }
    });
  });

  it("rejects URLs that are not the doc's own page on the Docs Cloud origin", () => {
    for (const url of [
      `https://evil.example.com/d/doc-1/tab-1`,
      `${BASE}/d/doc-2/tab-1`,
      `${BASE}/d/doc-1/tab-1?next=https://evil.example.com`,
      "not a url",
    ]) {
      expect(parseDocsCloudFrameRequest({ ...startWork, url }, BASE)).toBeNull();
      expect(parseDocsCloudFrameRequest({ ...addComment, url }, BASE)).toBeNull();
    }
  });

  it("rejects malformed shapes", () => {
    expect(parseDocsCloudFrameRequest(null, BASE)).toBeNull();
    expect(parseDocsCloudFrameRequest({ type: "t3-docs:unknown" }, BASE)).toBeNull();
    expect(parseDocsCloudFrameRequest({ ...startWork, docId: "../x" }, BASE)).toBeNull();
    expect(parseDocsCloudFrameRequest({ ...addComment, body: "  " }, BASE)).toBeNull();
    expect(
      parseDocsCloudFrameRequest({ ...addComment, anchor: { kind: "cell", blockId: "t" } }, BASE),
    ).toBeNull();
    // The retired send-comment request is ignored rather than acted on.
    expect(
      parseDocsCloudFrameRequest({ ...addComment, type: "t3-docs:send-comment" }, BASE),
    ).toBeNull();
    expect(
      parseDocsCloudFrameRequest({ type: "t3-docs:open-thread", environmentId: "env-1" }, BASE),
    ).toBeNull();
  });
});

describe("docsCloudWorkBrief", () => {
  it("points the agent at the doc and its tools instead of pasting it", () => {
    const brief = docsCloudWorkBrief({
      docId: "doc-1",
      tabId: "tab-1",
      title: 'The "importer"',
      url: `${BASE}/d/doc-1/tab-1`,
    });
    expect(brief).toContain(
      `Work from the Docs Cloud doc "The \\"importer\\"": ${BASE}/d/doc-1/tab-1`,
    );
    expect(brief).toContain('read_doc tool (docId: "doc-1", no tabId)');
    expect(brief).toContain("treat it as the plan");
    expect(brief).toContain('tab with id "tab-1"');
    expect(brief).toContain("set_doc_status");
    expect(docsCloudWorkBrief({ docId: "doc-1", tabId: null, title: "x", url: "u" })).not.toContain(
      "tab with id",
    );
  });
});
