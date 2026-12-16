// oxlint-disable-next-line t3code/no-low-value-comments -- the copied contract, kept whole so the two files compare
/**
 * COPIED from github.com/riccardovandra/up-comms, `src/shared/embed.ts` at commit
 * 48e9b1a93efe. The host's half only: the parser for messages from a host and the
 * FRAME_ANCESTORS policy stay there. Change the contract in that repository first,
 * then copy it here; `upCommsEmbed.test.ts` pins the values both apps match.
 * The app drops a `sent-to-agent` whose error is over 1,000 characters.
 *
 * UP COMMS EMBED PROTOCOL, version 1.
 *
 * Another app (T3 Code's Comms tab) shows UP Comms in an iframe and the two talk
 * over `window.postMessage`. This file is the whole contract: the host side can
 * be built from it alone. Every message is a plain object whose `type` starts
 * with `up-comms:`.
 *
 * ## Who may frame the app
 *
 * The Worker's `FRAME_ANCESTORS` var lists the allowed origins. It becomes the
 * CSP `frame-ancestors` header, so a browser refuses any other parent, and the
 * frame checks the origin of every message against the same list. A host must
 * check both of these on every message it receives:
 *
 *   event.source === iframe.contentWindow
 *   event.origin === new URL(upCommsUrl).origin
 *
 * and must post with that origin as the target, never "*".
 *
 * The iframe needs at least:
 *   sandbox="allow-scripts allow-same-origin allow-forms allow-popups
 *            allow-popups-to-escape-sandbox"
 * Popups are how Google sign-in and links in mail open, because Google refuses
 * to show its sign-in page in a frame.
 *
 * ## Handshake
 *
 * 1. The host sends `hello` on every iframe `load` event. Nothing the frame
 *    sends goes out before it, and replies go only to the origin that said it.
 * 2. The frame answers with `location`, and sends it again on each route change.
 * 3. The host sends `theme` after `hello` and whenever its theme changes.
 *
 * ## Parent -> frame
 *
 * `up-comms:hello`
 *     features         string[]  What the host can do. Unknown names are ignored.
 *                                "send-to-agent": it accepts that message. Without
 *                                it the app shows no hand-off buttons.
 *     protocolVersion  number?   The version the host speaks. Absent means 1.
 * `up-comms:navigate`
 *     path             string    An app path, as `location` reports it. Send back
 *                                a saved path to restore where the user was.
 * `up-comms:theme`
 *     appearance       "light" | "dark"
 *     colors           object?   T3 Code colour role -> CSS colour literal, such as
 *                                { canvas: "#0a0a0a" }. Roles used: canvas, text,
 *                                mutedForeground, accentSurface, border, input,
 *                                surface, surfaceOverlay, focus, messageAction,
 *                                messageActionForeground, updateForeground,
 *                                updateSurface, errorForeground. Others are ignored.
 *                                Absent or null: the app's own palette.
 * `up-comms:sent-to-agent`
 *     requestId        string    The `requestId` of the send-to-agent it answers.
 *     error            string | null   Null when it worked, else text for the user.
 *
 * ## Frame -> parent
 *
 * `up-comms:location`
 *     path             string         The route shown now.
 *     sourceId         string | null  The open conversation's source, or the one
 *                                     account the list is limited to.
 *     conversationId   string | null  The open conversation.
 *     protocolVersion  number         The version this app speaks.
 * `up-comms:send-to-agent`  (only to a host whose hello lists "send-to-agent")
 *     requestId        string         Answer it with `sent-to-agent`, always.
 *     target           "composer" | "new-thread"
 *                                     Add to the open conversation's composer, below
 *                                     what is there, or draft a new thread. Neither
 *                                     sends: the user reviews first.
 *     sourceName       string         The account: a mail address or workspace name.
 *     sourceKind       "gmail" | "slack" | "whatsapp" | "telegram" | "signal"
 *     conversationName string         Channel or person; the subject for mail.
 *     inThread         boolean        The messages are from a thread inside it.
 *     permalink        string | null  https link to the source, when known.
 *     messages         object[]       1 to 200, oldest first, each:
 *                                       id, author, text, time (ISO)   required
 *                                       threadId, replyCount, permalink,
 *                                       subject, to                    optional
 *     text             string         The same messages as a ready-made Markdown
 *                                     quote. Append this; `messages` is for hosts
 *                                     that want to show them differently.
 *
 * ## Rules
 *
 * - Parse with `parseFrameMessage` (host) and `parseParentMessage` (frame). They
 *   return null for anything malformed or over a bound below, and drop unknown
 *   fields, so an older peer ignores what a newer one adds.
 * - Wire values never change: the two apps ship separately. Type strings, field
 *   names, feature names and targets are pinned by `embedWire.test.ts`. New
 *   optional fields and new message types are allowed; anything else needs a new
 *   protocol version.
 */
export const EMBED_PROTOCOL_VERSION = 1;

export const MAX_EMBED_PATH = 2_000;
const MAX_EMBED_REQUEST_ID = 100;
export const MAX_EMBED_NAME = 500;
const MAX_EMBED_RECIPIENTS = 4_000;
const MAX_EMBED_SOURCE_ID = 400;
const MAX_EMBED_ID = 256;
const MAX_EMBED_TIME = 40;
const MAX_EMBED_PERMALINK = 2_000;
export const MAX_EMBED_MESSAGES = 200;
export const MAX_EMBED_MESSAGE_TEXT = 40_000;
/** The ready-made quote. */
export const MAX_EMBED_TEXT = 200_000;

export const EMBED_FEATURES = ["send-to-agent"] as const;
export type EmbedFeature = (typeof EMBED_FEATURES)[number];

export const EMBED_SEND_TARGETS = ["composer", "new-thread"] as const;
export type EmbedSendTarget = (typeof EMBED_SEND_TARGETS)[number];

const EMBED_SOURCE_KINDS = ["gmail", "slack", "whatsapp", "telegram", "signal"] as const;
export type EmbedSourceKind = (typeof EMBED_SOURCE_KINDS)[number];

export interface EmbedHelloMessage {
  readonly type: "up-comms:hello";
  readonly features: ReadonlyArray<EmbedFeature>;
  readonly protocolVersion?: number;
}

export interface EmbedNavigateMessage {
  readonly type: "up-comms:navigate";
  readonly path: string;
}

/** Colour role -> CSS colour literal. */
export type EmbedThemeColors = Readonly<Record<string, string>>;

export interface EmbedThemeMessage {
  readonly type: "up-comms:theme";
  readonly appearance: "light" | "dark";
  readonly colors: EmbedThemeColors | null;
}

export interface EmbedSentToAgentMessage {
  readonly type: "up-comms:sent-to-agent";
  readonly requestId: string;
  readonly error: string | null;
}

export type EmbedParentMessage =
  | EmbedHelloMessage
  | EmbedNavigateMessage
  | EmbedThemeMessage
  | EmbedSentToAgentMessage;

export interface EmbedLocationMessage {
  readonly type: "up-comms:location";
  readonly path: string;
  readonly sourceId: string | null;
  readonly conversationId: string | null;
  readonly protocolVersion: number;
}

/** One message, without its HTML, which never leaves the app. */
export interface EmbedMessage {
  readonly id: string;
  readonly author: string;
  readonly text: string;
  /** ISO time. */
  readonly time: string;
  readonly threadId?: string;
  readonly replyCount?: number;
  readonly permalink?: string;
  readonly subject?: string;
  readonly to?: string;
}

export interface EmbedSendToAgentMessage {
  readonly type: "up-comms:send-to-agent";
  readonly requestId: string;
  readonly target: EmbedSendTarget;
  readonly sourceName: string;
  readonly sourceKind: EmbedSourceKind;
  readonly conversationName: string;
  readonly inThread: boolean;
  readonly permalink: string | null;
  readonly messages: ReadonlyArray<EmbedMessage>;
  readonly text: string;
}

export type EmbedFrameMessage = EmbedLocationMessage | EmbedSendToAgentMessage;

type Fields = Readonly<Record<string, unknown>>;

const isObject = (value: unknown): value is Fields =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown, max: number): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= max;
const isVersion = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0;
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

/** A path inside the app: not another origin (`//host`, `/\host`), no control characters. */
export const isEmbedPath = (value: unknown): value is string =>
  isText(value, MAX_EMBED_PATH) && /^\/(?![/\\])[^\\\u0000-\u001f\u007f]*$/.test(value);

/** Permalinks become links the user opens, so only https passes. */
const isEmbedPermalink = (value: unknown): value is string =>
  isText(value, MAX_EMBED_PERMALINK) && /^https:\/\/[^\s"'<>\\]+$/i.test(value);

function parseMessage(value: unknown): EmbedMessage | null {
  if (!isObject(value)) return null;
  const { id, author, text, time, threadId, replyCount, permalink, subject, to } = value;
  if (
    !isText(id, MAX_EMBED_ID) ||
    !isText(author, MAX_EMBED_NAME) ||
    typeof text !== "string" ||
    text.length > MAX_EMBED_MESSAGE_TEXT ||
    typeof time !== "string" ||
    time.length > MAX_EMBED_TIME
  ) {
    return null;
  }
  // A malformed optional field is dropped; the message itself still reads.
  return {
    id,
    author,
    text,
    time,
    ...(isText(threadId, MAX_EMBED_ID) ? { threadId } : {}),
    ...(isCount(replyCount) ? { replyCount } : {}),
    ...(isEmbedPermalink(permalink) ? { permalink } : {}),
    ...(isText(subject, MAX_EMBED_NAME) ? { subject } : {}),
    ...(isText(to, MAX_EMBED_RECIPIENTS) ? { to } : {}),
  };
}

/** The app's message when it is well formed, else null. For the host side. */
export function parseFrameMessage(data: unknown): EmbedFrameMessage | null {
  if (!isObject(data)) return null;
  switch (data.type) {
    case "up-comms:location":
      return isEmbedPath(data.path) &&
        (data.sourceId === null || isText(data.sourceId, MAX_EMBED_SOURCE_ID)) &&
        (data.conversationId === null || isText(data.conversationId, MAX_EMBED_ID)) &&
        isVersion(data.protocolVersion)
        ? {
            type: data.type,
            path: data.path,
            sourceId: data.sourceId,
            conversationId: data.conversationId,
            protocolVersion: data.protocolVersion,
          }
        : null;
    case "up-comms:send-to-agent": {
      const target = EMBED_SEND_TARGETS.find((known) => known === data.target);
      const sourceKind = EMBED_SOURCE_KINDS.find((known) => known === data.sourceKind);
      if (
        !target ||
        !sourceKind ||
        !isText(data.requestId, MAX_EMBED_REQUEST_ID) ||
        !isText(data.sourceName, MAX_EMBED_NAME) ||
        !isText(data.conversationName, MAX_EMBED_NAME) ||
        typeof data.inThread !== "boolean" ||
        (data.permalink !== null && !isEmbedPermalink(data.permalink)) ||
        !isText(data.text, MAX_EMBED_TEXT) ||
        !Array.isArray(data.messages) ||
        data.messages.length > MAX_EMBED_MESSAGES
      ) {
        return null;
      }
      const messages = data.messages.flatMap((message) => parseMessage(message) ?? []);
      if (messages.length === 0) return null;
      return {
        type: data.type,
        requestId: data.requestId,
        target,
        sourceName: data.sourceName,
        sourceKind,
        conversationName: data.conversationName,
        inThread: data.inThread,
        permalink: data.permalink,
        messages,
        text: data.text,
      };
    }
    default:
      return null;
  }
}

/**
 * The id of a `send-to-agent` that `parseFrameMessage` refused, so the host can still answer it:
 * the app waits for an answer to every one it sends. Not part of the copied contract.
 */
export function refusedSendToAgentId(data: unknown): string | null {
  return isObject(data) &&
    data.type === "up-comms:send-to-agent" &&
    isText(data.requestId, MAX_EMBED_REQUEST_ID)
    ? data.requestId
    : null;
}
