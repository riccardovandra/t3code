/**
 * Comms over korotovsky's slack-mcp-server (1.3.x), run as an MCP server from settings.json.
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
// Listed apart: a workspace with ~1000 channels would push every DM past the limit.
const CHANNEL_TYPES = "public_channel,private_channel";
const DIRECT_TYPES = "im,mpim";
const PAGE_LIMIT = "50";
const THREAD_LIMIT = "200";
// With a user token (xoxp) the server scans channels one by one and can take
// minutes, so the list shows without unread counts rather than waiting. The bound
// stays under the web client's 15 s slow-request warning, which this poll must not trip.
const UNREADS_TIMEOUT = "10 seconds";
const MAX_USER_LOOKUPS = 20;

/** Slack timestamps (`1796374683.685249`) are seconds since the epoch. */
const tsToIso = (ts: string): string | null => {
  const seconds = Number(ts);
  return ts && Number.isFinite(seconds)
    ? DateTime.formatIso(DateTime.makeUnsafe(seconds * 1000))
    : null;
};

/** DMs have `D` ids; group DMs have `C` ids and the `@` names DMs use. */
const conversationKind = (id: string, name: string, type = ""): CommsConversationKind => {
  if (type === "dm" || id.startsWith("D")) return "dm";
  if (type === "group_dm" || name.startsWith("mpdm-") || name.startsWith("@")) return "group";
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
    // A group DM someone named keeps that name; the rest list their people.
    if (/^@(?!mpdm-)/.test(name)) return name.slice(1);
    const people = /^Group (?:DM|messaging) with:?\s*(.+)$/.exec(purpose)?.[1]?.trim();
    if (people) {
      return people.includes(",") ? people : people.replaceAll("@", "").split(/\s+/).join(", ");
    }
  }
  return name;
};

/** Slack escapes `< > &`; link unfurls can arrive escaped twice (`&amp;#39;`). */
const unescapeSlack = (text: string): string =>
  text
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&")
    .replace(/&#(\d{1,5});/g, (_, code: string) => String.fromCharCode(Number(code)));

/** `F0CL47JCA02 (photo.jpeg)` entries from the AttachmentIDs column. */
const fileLines = (attachments: string): Array<string> =>
  [...attachments.matchAll(/\bF[A-Z0-9]{8,}\b(?: \(([^)]*)\))?/g)].map((match) =>
    match[1] ? `[file: ${match[1]}]` : "[file]",
  );

const MENTION = /<@([UW][A-Z0-9]+)>/g;

/** Rewrites bare `<@U123>` mentions to `<@U123|Name>` for the names known so far. */
const nameMentions = (text: string, names: ReadonlyMap<string, string>): string =>
  text.replace(MENTION, (whole, id: string) => {
    const name = names.get(id)?.replace(/[|>]/g, "");
    return name ? `<@${id}|${name}>` : whole;
  });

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

/**
 * Group DM names list everyone, the viewer included. The one person every group
 * shares is the viewer, so it is left out once two or more groups agree.
 */
export const withoutViewer = (
  conversations: ReadonlyArray<CommsConversation>,
): Array<CommsConversation> => {
  const groups = conversations.filter((c) => c.kind === "group" && c.name.includes(", "));
  if (groups.length < 2) return [...conversations];
  const [first, ...rest] = groups.map((c) => new Set(c.name.split(", ")));
  const shared = [...first!].filter((name) => rest.every((names) => names.has(name)));
  if (shared.length !== 1) return [...conversations];
  return conversations.map((c) =>
    groups.includes(c)
      ? {
          ...c,
          name: c.name
            .split(", ")
            .filter((name) => name !== shared[0])
            .join(", "),
        }
      : c,
  );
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
        text: [unescapeSlack(row["Text"] ?? ""), ...fileLines(row["AttachmentIDs"] ?? "")]
          .filter(Boolean)
          .join("\n"),
        time: row["Time"] || tsToIso(row["MsgID"]!) || "",
        ...(permalink ? { permalink } : {}),
      };
    })
    .toSorted((a, b) => Number(a.id) - Number(b.id));
  return { messages, nextCursor: csvCursor(records) };
};

/** Display names the rows themselves carry, by person id. */
const authorNames = (csv: string): Map<string, string> =>
  new Map(
    parseCsv(csv).flatMap((row) => {
      const id = row["UserID"] ?? "";
      const name = row["RealName"] || row["UserName"] || "";
      return id && name ? [[id, name] as const] : [];
    }),
  );

/** `users_search` answers one CSV row per person; an id query matches exactly. */
const userNameFrom = (csv: string): string | null => {
  const row = parseCsv(csv)[0];
  return row ? row["RealName"] || row["DisplayName"] || row["UserName"] || null : null;
};

export const makeSlackSource: CommsSourceAdapterFactory = (session, cache) => {
  const listed = (channelTypes: string, query?: string) =>
    callToolText(session, "channels_list", {
      channel_types: channelTypes,
      limit: CHANNEL_LIMIT,
      ...(query ? { query } : {}),
    });

  /** Looks up people mentioned but not yet named, once per source, and caches them. */
  const learnMentionedNames = Effect.fn("SlackSource.learnMentionedNames")(function* (
    texts: ReadonlyArray<string>,
  ) {
    const unknown = new Set<string>();
    for (const text of texts) {
      for (const match of text.matchAll(MENTION)) {
        if (!cache.userNames.has(match[1]!)) unknown.add(match[1]!);
      }
    }
    yield* Effect.forEach(
      [...unknown].slice(0, MAX_USER_LOOKUPS),
      (id) =>
        callToolText(session, "users_search", { query: id, limit: 1 }).pipe(
          Effect.map(userNameFrom),
          Effect.tap((name) => Effect.sync(() => name && cache.userNames.set(id, name))),
          Effect.ignore,
        ),
      { concurrency: 4, discard: true },
    );
  });

  return {
    conversations: Effect.fn("SlackSource.conversations")(function* (input) {
      if (input.unread) {
        const unreads = yield* callToolText(session, "conversations_unreads", {
          include_messages: false,
          max_channels: 50,
        }).pipe(Effect.timeout(UNREADS_TIMEOUT), Effect.option);
        return unreads._tag === "Some"
          ? { conversations: toConversations("", unreads.value), unreadKnown: true }
          : { conversations: [], unreadKnown: false };
      }
      const [channels, direct] = yield* Effect.all(
        [listed(CHANNEL_TYPES, input.query), listed(DIRECT_TYPES, input.query)],
        { concurrency: 2 },
      );
      return {
        conversations: [
          ...toConversations(channels, null),
          ...withoutViewer(toConversations(direct, null)),
        ],
        unreadKnown: false,
      };
    }),

    messages: Effect.fn("SlackSource.messages")(function* (input) {
      const csv = yield* callToolText(
        session,
        input.threadId ? "conversations_replies" : "conversations_history",
        {
          channel_id: input.conversationId,
          ...(input.threadId ? { thread_ts: input.threadId } : {}),
          // The server rejects a limit alongside a cursor.
          ...(input.cursor
            ? { cursor: input.cursor }
            : { limit: input.threadId ? THREAD_LIMIT : PAGE_LIMIT }),
        },
      );
      for (const [id, name] of authorNames(csv)) cache.userNames.set(id, name);
      const page = toMessages(csv);
      yield* learnMentionedNames(page.messages.map((message) => message.text));
      return {
        ...page,
        messages: page.messages.map((message) => ({
          ...message,
          text: nameMentions(message.text, cache.userNames),
        })),
      };
    }),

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
  };
};
