/**
 * Comms over korotovsky's slack-mcp-server (1.3.x), the hub's Slack server.
 * Its tools answer in CSV; see `slackCsv.ts` and the fixtures beside the tests.
 *
 * @module comms/slackSource
 */
import {
  CommsError,
  type CommsConversation,
  type CommsConversationKind,
  type CommsMessage,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { type CsvRecord, csvCursor, parseCsv } from "./slackCsv.ts";
import { callToolText, type CommsSourceAdapterFactory, listToolNames } from "./sourceAdapter.ts";

const SLACK_SEND_TOOL = "conversations_add_message";
export const SLACK_SEND_DISABLED =
  "Sending is off for this Slack connection. Set SLACK_MCP_ADD_MESSAGE_TOOL=true in Settings → MCP servers.";

const CHANNEL_LIMIT = 999;
const CHANNEL_TYPES = "public_channel,private_channel,im,mpim";
const PAGE_LIMIT = "50";
const THREAD_LIMIT = "200";
// With a user token (xoxp) the server scans channels one by one and can take
// minutes, so the list shows without unread counts rather than waiting.
const UNREADS_TIMEOUT = "15 seconds";

/** Slack timestamps (`1796374683.685249`) are seconds since the epoch. */
const tsToIso = (ts: string): string | null => {
  const seconds = Number(ts);
  return ts && Number.isFinite(seconds)
    ? DateTime.formatIso(DateTime.makeUnsafe(seconds * 1000))
    : null;
};

const conversationKind = (id: string, name: string, type = ""): CommsConversationKind => {
  if (type === "dm" || id.startsWith("D")) return "dm";
  if (type === "group_dm" || name.startsWith("mpdm-")) return "group";
  return "channel";
};

/** DMs read better as the person's name, which the server puts in the purpose. */
const displayName = (record: CsvRecord, kind: CommsConversationKind): string => {
  const name = record["Name"] ?? record["ChannelName"] ?? "";
  const purpose = (record["Purpose"] ?? "").trim();
  if (kind === "dm") {
    const person = /^DM with (.+)$/.exec(purpose)?.[1]?.trim();
    return person || name.replace(/^@/, "");
  }
  if (kind === "group") {
    const people = /^Group messaging with:\s*(.+)$/.exec(purpose)?.[1];
    if (people) return people.replaceAll("@", "").split(/\s+/).join(", ");
  }
  return name;
};

/** Slack escapes these three in message text. */
const unescapeSlack = (text: string): string =>
  text.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&");

/** `<url|label>` reads as its label and `<url>` as the URL in a one-line preview. */
const plainSlackText = (text: string): string =>
  text
    .replace(/<([^|>]+)\|([^>]+)>/g, "$2")
    .replace(/<(https?:[^>]+)>/g, "$1")
    .trim();

export const toConversations = (
  channelsCsv: string,
  unreadsCsv: string | null,
): Array<CommsConversation> => {
  const unreads = new Map(
    (unreadsCsv ? parseCsv(unreadsCsv) : []).map((row) => [row["ChannelID"] ?? "", row]),
  );
  const byId = new Map<string, CommsConversation>();
  for (const row of parseCsv(channelsCsv)) {
    const id = row["ID"] ?? "";
    if (!id) continue;
    const kind = conversationKind(id, row["Name"] ?? "");
    const unread = unreads.get(id);
    byId.set(id, {
      id,
      name: displayName(row, kind),
      kind,
      unreadCount: Number(unread?.["UnreadCount"] ?? 0) || 0,
      lastActivity: unread ? tsToIso(unread["Latest"] ?? "") : null,
      preview: plainSlackText(row["Topic"] ?? "") || null,
    });
  }
  // The unread scan can name a conversation the channel list did not return.
  for (const [id, row] of unreads) {
    if (!id || byId.has(id)) continue;
    const kind = conversationKind(id, row["ChannelName"] ?? "", row["ChannelType"]);
    byId.set(id, {
      id,
      name: displayName(row, kind),
      kind,
      unreadCount: Number(row["UnreadCount"] ?? 0) || 0,
      lastActivity: tsToIso(row["Latest"] ?? ""),
      preview: null,
    });
  }
  return [...byId.values()];
};

export const toMessages = (
  csv: string,
): { messages: Array<CommsMessage>; nextCursor: string | null } => {
  const records = parseCsv(csv);
  const messages = records
    .filter((row) => row["MsgID"])
    .map((row): CommsMessage => {
      const threadId = row["ThreadTs"]?.trim();
      const permalink = row["Permalink"]?.trim();
      return {
        id: row["MsgID"]!,
        ...(threadId ? { threadId } : {}),
        author: row["RealName"] || row["UserName"] || row["BotName"] || row["UserID"] || "Unknown",
        text: unescapeSlack(row["Text"] ?? ""),
        time: row["Time"] || tsToIso(row["MsgID"]!) || "",
        ...(permalink ? { permalink } : {}),
      };
    })
    .toSorted((a, b) => Number(a.id) - Number(b.id));
  return { messages, nextCursor: csvCursor(records) };
};

export const makeSlackSource: CommsSourceAdapterFactory = (session) => ({
  conversations: Effect.fn("SlackSource.conversations")(function* (input) {
    if (input.query) {
      const found = yield* callToolText(session, "channels_list", {
        channel_types: CHANNEL_TYPES,
        limit: CHANNEL_LIMIT,
        query: input.query,
      });
      return { conversations: toConversations(found, null), unreadKnown: false };
    }
    const [channels, unreads] = yield* Effect.all(
      [
        callToolText(session, "channels_list", {
          channel_types: CHANNEL_TYPES,
          limit: CHANNEL_LIMIT,
        }),
        callToolText(session, "conversations_unreads", {
          include_messages: false,
          max_channels: 50,
        }).pipe(Effect.timeout(UNREADS_TIMEOUT), Effect.option),
      ],
      { concurrency: 2 },
    );
    const unreadsCsv = unreads._tag === "Some" ? unreads.value : null;
    return {
      conversations: toConversations(channels, unreadsCsv),
      unreadKnown: unreadsCsv !== null,
    };
  }),

  messages: (input) =>
    callToolText(session, input.threadId ? "conversations_replies" : "conversations_history", {
      channel_id: input.conversationId,
      ...(input.threadId ? { thread_ts: input.threadId } : {}),
      // The server rejects a limit alongside a cursor.
      ...(input.cursor
        ? { cursor: input.cursor }
        : { limit: input.threadId ? THREAD_LIMIT : PAGE_LIMIT }),
    }).pipe(Effect.map(toMessages)),

  send: Effect.fn("SlackSource.send")(function* (input) {
    const tools = yield* listToolNames(session);
    if (!tools.has(SLACK_SEND_TOOL)) {
      return yield* new CommsError({ reason: "send_disabled", detail: SLACK_SEND_DISABLED });
    }
    const reply = yield* callToolText(session, SLACK_SEND_TOOL, {
      channel_id: input.conversationId,
      ...(input.threadId ? { thread_ts: input.threadId } : {}),
      payload: input.text,
      content_type: "text/markdown",
    }).pipe(
      Effect.mapError((error) =>
        /SLACK_MCP_ADD_MESSAGE_TOOL|disabled/i.test(error.detail ?? "")
          ? new CommsError({ reason: "send_disabled", detail: SLACK_SEND_DISABLED })
          : error,
      ),
    );
    return { messageId: toMessages(reply).messages.at(-1)?.id ?? null };
  }),

  markRead: (input) =>
    callToolText(session, "conversations_mark", {
      channel_id: input.conversationId,
      ...(input.upToMessageId ? { ts: input.upToMessageId } : {}),
    }).pipe(Effect.asVoid),
});
