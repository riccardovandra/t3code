import type { McpServerConfig, McpServerVariable } from "@t3tools/contracts/agentTools";
import type { ServerSettingsPatch } from "@t3tools/contracts/settings";
import { compactDynamicToolOutput, type DocsCloudReference } from "@t3tools/shared/toolOutput";

/**
 * UP Docs (Docs Cloud) is the settings.json MCP server named `docs-cloud`: its
 * URL gives the app's origin, and its sensitive Authorization header is the
 * bearer token. Removing the server turns Docs Cloud off everywhere.
 */
export const DOCS_CLOUD_SERVER_NAME = "docs-cloud";

type McpServerRecord = Readonly<Record<string, McpServerConfig>>;

export interface DocsCloudConfig {
  /** The app's origin, such as `https://docs.example.com`. */
  readonly baseUrl: string;
  readonly enabled: boolean;
  /** Whether a token is saved, so saving again may leave the token field empty. */
  readonly hasToken: boolean;
}

const isAuthorization = (header: McpServerVariable) =>
  header.name.toLowerCase() === "authorization";

export function docsCloudConfig(servers: McpServerRecord | undefined): DocsCloudConfig | null {
  const server = servers?.[DOCS_CLOUD_SERVER_NAME];
  if (!server || server.transport.type !== "http") return null;
  const baseUrl = docsCloudOrigin(server.transport.url);
  const token = server.transport.headers.find(isAuthorization);
  return baseUrl === null
    ? null
    : {
        baseUrl,
        enabled: server.enabled,
        hasToken: token !== undefined && (token.valueRedacted === true || token.value !== ""),
      };
}

/**
 * The origin the Docs panel embeds, or null while the server is missing or
 * disabled. Agents only get Docs Cloud from an enabled server, so a disabled
 * one turns it off for both.
 */
export function docsCloudBaseUrl(servers: McpServerRecord | undefined): string | null {
  const config = docsCloudConfig(servers);
  return config?.enabled ? config.baseUrl : null;
}

function docsCloudOrigin(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

/**
 * The settings change that connects Docs Cloud, or updates its address or
 * token. The token goes in as a sensitive header, which the server moves to
 * its secret store. While the origin stays the same, an empty token keeps the
 * stored one and other saved headers are kept; a new origin starts clean.
 */
export function docsCloudSettingsPatch(input: {
  readonly baseUrl: string;
  readonly token: string;
  readonly existing: McpServerConfig | undefined;
}):
  | { readonly ok: true; readonly patch: ServerSettingsPatch }
  | { readonly ok: false; readonly error: "url" | "token" } {
  const baseUrl = docsCloudOrigin(input.baseUrl);
  if (baseUrl === null) return { ok: false, error: "url" };
  const token = input.token.trim().replace(/^bearer\s+/i, "");
  // Saved headers, the token among them, only go back to the origin they were saved for.
  const existingHeaders =
    input.existing?.transport.type === "http" &&
    docsCloudOrigin(input.existing.transport.url) === baseUrl
      ? input.existing.transport.headers
      : [];
  const storedToken = existingHeaders
    .filter(isAuthorization)
    .find((header) => header.valueRedacted === true || header.value !== "");
  if (token === "" && storedToken === undefined) return { ok: false, error: "token" };
  const authorization: McpServerVariable =
    token === "" && storedToken !== undefined
      ? storedToken
      : { name: "Authorization", value: `Bearer ${token}`, sensitive: true };
  return {
    ok: true,
    patch: {
      mcpServers: {
        [DOCS_CLOUD_SERVER_NAME]: {
          enabled: true,
          transport: {
            type: "http",
            url: `${baseUrl}/mcp`,
            headers: [
              ...existingHeaders.filter((header) => !isAuthorization(header)),
              authorization,
            ],
          },
        },
      },
    },
  };
}

/** The settings change that disconnects Docs Cloud; the server deletes the stored token with it. */
export const DOCS_CLOUD_DISCONNECT_PATCH: ServerSettingsPatch = {
  mcpServers: { [DOCS_CLOUD_SERVER_NAME]: null },
};

/** The app path for a Docs Cloud URL, or null when it belongs to another origin. */
export function docsCloudPath(url: string, baseUrl: string): string | null {
  try {
    const parsed = new URL(url);
    return parsed.origin === new URL(baseUrl).origin ? parsed.pathname : null;
  } catch {
    return null;
  }
}

const DOCS_CLOUD_TOOLS = ["create_doc", "create_tab"] as const;
type DocsCloudToolName = (typeof DOCS_CLOUD_TOOLS)[number];

/**
 * `mcp__docs-cloud__x` (Claude), `docs-cloud.x` (Codex), `t3u-<hex>-docs-cloud_x` (OpenCode;
 * `t3-mcp-<hex>-` in threads from the retired fork hub) or bare. The result's URL must also be on
 * the configured origin, so a same-named tool elsewhere cannot open the panel.
 */
function docsCloudToolName(toolName: string | null | undefined): DocsCloudToolName | null {
  const name = toolName?.trim().toLowerCase();
  if (!name) return null;
  const tool = DOCS_CLOUD_TOOLS.find((candidate) => name.endsWith(candidate));
  if (!tool) return null;
  const server = name
    .slice(0, -tool.length)
    .replace(/^mcp(__|-|_)/, "")
    .replace(/^(t3u|t3-mcp)-[0-9a-f]{8}-/, "")
    .replace(/[\s._:/·-]+$/, "")
    .replace(/_/g, "-");
  return server === "" || server === DOCS_CLOUD_SERVER_NAME ? tool : null;
}

export interface DocsCloudToolResult {
  readonly kind: "doc-created" | "tab-added";
  readonly ref: DocsCloudReference;
}

/** The doc or tab a completed Docs Cloud create_doc or create_tab call made. */
export function docsCloudToolResult(item: {
  readonly toolName: string | null | undefined;
  readonly status: string;
  readonly output?: unknown;
}): DocsCloudToolResult | null {
  if (item.status !== "completed") return null;
  const tool = docsCloudToolName(item.toolName);
  if (tool === null) return null;
  const output = compactDynamicToolOutput(item.output);
  const ref = output?.isError ? undefined : output?.docsCloud;
  if (!ref) return null;
  if (tool === "create_tab") return { kind: "tab-added", ref };
  return ref.docTitle === undefined ? null : { kind: "doc-created", ref };
}

/** Like docsCloudToolResult, but only for the configured Docs Cloud, with the app path to open. */
export function docsCloudToolEvent(
  item: Parameters<typeof docsCloudToolResult>[0],
  baseUrl: string,
): (DocsCloudToolResult & { readonly path: string }) | null {
  const result = docsCloudToolResult(item);
  const path = result ? docsCloudPath(result.ref.url, baseUrl) : null;
  return result && path !== null ? { ...result, path } : null;
}

/** A thread by the environment that owns it, as the Docs Cloud embed names it. */
export interface DocsCloudThreadRef {
  readonly environmentId: string;
  readonly threadId: string;
}

export interface DocsCloudStartWork {
  readonly docId: string;
  readonly tabId: string | null;
  readonly title: string;
  readonly url: string;
}

/** The table cell or diagram label a Docs Cloud comment is on. */
export type DocsCloudCommentAnchor =
  | {
      readonly kind: "cell";
      readonly blockId: string;
      readonly rowId: string;
      readonly colId: string;
    }
  | { readonly kind: "label"; readonly blockId: string; readonly textId: string };

/** A Docs Cloud comment to add to the open conversation's composer. */
export interface DocsCloudCommentForChat {
  readonly docId: string;
  readonly tabId: string;
  readonly docTitle: string;
  readonly url: string;
  readonly commentId: string;
  readonly quote: string;
  readonly body: string;
  readonly anchor: DocsCloudCommentAnchor | null;
}

/**
 * A comment on a Docs Cloud Draw.io diagram to add to the composer. The frame
 * sends it as `add-comment-to-chat` with `diagramId`, `diagramTitle` and
 * `diagramPage`, empty `docId` and `tabId`, and the diagram's page as `url`,
 * once the host lists DOCS_CLOUD_DIAGRAM_COMMENTS_FEATURE.
 */
export interface DocsCloudDiagramCommentForChat {
  readonly diagramId: string;
  readonly diagramTitle: string;
  /** The diagram page's name, or null when it has none. */
  readonly page: string | null;
  readonly url: string;
  /** The thread's root comment. */
  readonly commentId: string;
  /** The shape's label, or "" for a pin on empty space. */
  readonly quote: string;
  readonly body: string;
}

/** Listed in `hello` so the frame sends diagram comments too. */
export const DOCS_CLOUD_DIAGRAM_COMMENTS_FEATURE = "add-diagram-comment-to-chat";

/** Copy the doc into another app; T3 Code answers with `sent-to` and the same requestId. */
export interface DocsCloudSendToRequest {
  readonly requestId: string;
  readonly target: "notion";
  readonly docId: string;
  readonly title: string;
  readonly url: string;
}

/** The Docs Cloud frame's requests that T3 Code acts on beyond `location`. */
export type DocsCloudFrameRequest =
  | ({ readonly type: "t3-docs:start-work" } & DocsCloudStartWork)
  | {
      readonly type: "t3-docs:resolve-threads";
      readonly threads: ReadonlyArray<DocsCloudThreadRef>;
    }
  | ({ readonly type: "t3-docs:open-thread" } & DocsCloudThreadRef)
  | ({ readonly type: "t3-docs:thread-linked"; readonly docId: string } & DocsCloudThreadRef)
  | ({ readonly type: "t3-docs:add-comment-to-chat" } & DocsCloudCommentForChat)
  | ({ readonly type: "t3-docs:add-comment-to-chat" } & DocsCloudDiagramCommentForChat)
  | ({ readonly type: "t3-docs:send-to" } & DocsCloudSendToRequest);

/** True for the diagram form of `add-comment-to-chat`. */
export const isDocsCloudDiagramComment = (
  request: DocsCloudCommentForChat | DocsCloudDiagramCommentForChat,
): request is DocsCloudDiagramCommentForChat => "diagramId" in request;

const DOCS_CLOUD_ID = /^[A-Za-z0-9_-]{1,64}$/;
const isId = (value: unknown): value is string =>
  typeof value === "string" && DOCS_CLOUD_ID.test(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length <= max;
const isRef = (value: unknown): value is DocsCloudThreadRef => {
  if (typeof value !== "object" || value === null) return false;
  const ref = value as Record<string, unknown>;
  return (
    isText(ref.environmentId, 200) &&
    ref.environmentId !== "" &&
    isText(ref.threadId, 200) &&
    ref.threadId !== ""
  );
};

const ANCHOR_ID = /^[A-Za-z0-9_:.-]{1,128}$/;
const isAnchorId = (value: unknown): value is string =>
  typeof value === "string" && ANCHOR_ID.test(value);

/** The anchor when absent or well formed; undefined when present but malformed. */
function parseCommentAnchor(value: unknown): DocsCloudCommentAnchor | null | undefined {
  if (value === null || value === undefined) return null;
  if (typeof value !== "object") return undefined;
  const anchor = value as Record<string, unknown>;
  if (anchor.kind === "cell") {
    return isAnchorId(anchor.blockId) && isAnchorId(anchor.rowId) && isAnchorId(anchor.colId)
      ? { kind: "cell", blockId: anchor.blockId, rowId: anchor.rowId, colId: anchor.colId }
      : undefined;
  }
  if (anchor.kind === "label") {
    return isAnchorId(anchor.blockId) && isAnchorId(anchor.textId)
      ? { kind: "label", blockId: anchor.blockId, textId: anchor.textId }
      : undefined;
  }
  return undefined;
}

/** True when `url` is the doc's own page (optionally at a tab) on the Docs Cloud origin. */
function isDocUrl(
  url: unknown,
  origin: string,
  docId: string,
  tabId: string | null,
): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    const path = tabId === null ? `/d/${docId}` : `/d/${docId}/${tabId}`;
    return parsed.origin === origin && parsed.pathname === path && parsed.search === "";
  } catch {
    return false;
  }
}

/** True when `url` is the diagram's own page on the Docs Cloud origin. */
function isDiagramUrl(url: unknown, origin: string, diagramId: string): url is string {
  if (typeof url !== "string") return false;
  try {
    const parsed = new URL(url);
    return (
      parsed.origin === origin &&
      parsed.pathname === `/diagrams/${diagramId}` &&
      parsed.search === ""
    );
  } catch {
    return false;
  }
}

/** The diagram form of `add-comment-to-chat`: no doc or tab, no doc anchor, the diagram's own URL. */
function parseDiagramComment(
  message: Record<string, unknown>,
  origin: string,
): ({ readonly type: "t3-docs:add-comment-to-chat" } & DocsCloudDiagramCommentForChat) | null {
  const { diagramId, commentId, quote, body, url } = message;
  const diagramTitle = message.diagramTitle ?? message.docTitle;
  const page = message.diagramPage ?? null;
  const noDoc = (value: unknown) => value === undefined || value === "";
  if (!isId(diagramId) || !isId(commentId) || !noDoc(message.docId) || !noDoc(message.tabId)) {
    return null;
  }
  if (message.anchor !== undefined && message.anchor !== null) return null;
  if (!isText(diagramTitle, 500) || !isText(quote, 2_000) || !isText(body, 10_000)) return null;
  if (page !== null && !isText(page, 200)) return null;
  if (body.trim() === "" || !isDiagramUrl(url, origin, diagramId)) return null;
  return {
    type: "t3-docs:add-comment-to-chat",
    diagramId,
    // oxlint-disable-next-line t3code/no-untranslated-copy -- a fallback title that goes into agent prompts, which stay English
    diagramTitle: diagramTitle.trim() || "Untitled diagram",
    page,
    url,
    commentId,
    quote,
    body,
  };
}

/**
 * The frame's request, or null when it is not one or is malformed. Origin and
 * source are the caller's checks. Doc URLs must be the doc's own page on the
 * Docs Cloud origin, because they go into prompts an agent follows.
 */
export function parseDocsCloudFrameRequest(
  value: unknown,
  origin: string,
): DocsCloudFrameRequest | null {
  if (typeof value !== "object" || value === null) return null;
  const message = value as Record<string, unknown>;
  switch (message.type) {
    case "t3-docs:start-work": {
      const { docId, title, url } = message;
      const tabId = message.tabId ?? null;
      if (!isId(docId) || (tabId !== null && !isId(tabId)) || !isText(title, 500)) return null;
      if (!isDocUrl(url, origin, docId, tabId)) return null;
      // oxlint-disable-next-line t3code/no-untranslated-copy -- a fallback title that goes into agent prompts, which stay English
      return { type: message.type, docId, tabId, title: title.trim() || "Untitled", url };
    }
    case "t3-docs:resolve-threads":
      return Array.isArray(message.threads) && message.threads.length <= 200
        ? {
            type: message.type,
            threads: message.threads
              .filter(isRef)
              .map(({ environmentId, threadId }) => ({ environmentId, threadId })),
          }
        : null;
    case "t3-docs:open-thread":
      return isRef(message)
        ? { type: message.type, environmentId: message.environmentId, threadId: message.threadId }
        : null;
    case "t3-docs:thread-linked":
      return isId(message.docId) && isRef(message)
        ? {
            type: message.type,
            docId: message.docId,
            environmentId: message.environmentId,
            threadId: message.threadId,
          }
        : null;
    case "t3-docs:add-comment-to-chat": {
      if (message.diagramId !== undefined) return parseDiagramComment(message, origin);
      const { docId, tabId, docTitle, url, commentId, quote, body } = message;
      if (!isId(docId) || !isId(tabId) || !isId(commentId)) return null;
      if (!isText(docTitle, 500) || !isText(quote, 2_000) || !isText(body, 10_000)) return null;
      if (body.trim() === "" || !isDocUrl(url, origin, docId, tabId)) return null;
      const anchor = parseCommentAnchor(message.anchor);
      if (anchor === undefined) return null;
      return {
        type: message.type,
        docId,
        tabId,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- a fallback title that goes into agent prompts, which stay English
        docTitle: docTitle.trim() || "Untitled",
        url,
        commentId,
        quote,
        body,
        anchor,
      };
    }
    case "t3-docs:send-to": {
      const { requestId, target, docId, title, url } = message;
      if (!isId(requestId) || target !== "notion" || !isId(docId) || !isText(title, 500)) {
        return null;
      }
      if (!isDocUrl(url, origin, docId, null)) return null;
      return {
        type: message.type,
        requestId,
        target,
        docId,
        // oxlint-disable-next-line t3code/no-untranslated-copy -- a fallback title that goes into agent prompts, which stay English
        title: title.trim() || "Untitled",
        url,
      };
    }
    default:
      return null;
  }
}

/**
 * The drafted first message of a thread started from a doc. The doc is the
 * plan, so the agent reads all of it through the docs-cloud tools rather than
 * a pasted copy that would go stale.
 */
export function docsCloudWorkBrief(work: DocsCloudStartWork): string {
  return [
    `Work from the Docs Cloud doc ${JSON.stringify(work.title)}: ${work.url}`,
    "",
    `Read the whole doc first with the docs-cloud read_doc tool (docId: "${work.docId}", no tabId) and treat it as the plan for this thread.${work.tabId === null ? "" : ` I started from the tab with id "${work.tabId}".`} Follow its steps and decisions, and check with me before departing from them.`,
    `When you begin, set the doc's status to in_progress with set_doc_status. Keep the doc current as the work changes the plan, and set it to done only when I confirm the work is finished.`,
  ].join("\n");
}
