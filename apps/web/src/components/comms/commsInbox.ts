import type { CommsConversation, CommsSource } from "@t3tools/contracts/comms";

/** The location's `sourceId` for the merged view across every source. */
export const COMMS_ALL_SOURCES = "all";

/** Unread counts onto the listed conversations, plus unread ones the list left out. */
export function withUnreadCounts(
  listed: ReadonlyArray<CommsConversation>,
  unread: ReadonlyArray<CommsConversation>,
): Array<CommsConversation> {
  const unreadById = new Map(unread.map((conversation) => [conversation.id, conversation]));
  const merged = listed.map((conversation) => {
    const counted = unreadById.get(conversation.id);
    unreadById.delete(conversation.id);
    return counted
      ? { ...conversation, unreadCount: counted.unreadCount, lastActivity: counted.lastActivity }
      : conversation;
  });
  return [...merged, ...unreadById.values()];
}

export interface CommsInboxFeed {
  readonly source: CommsSource;
  readonly listed: ReadonlyArray<CommsConversation> | null;
  readonly unread: ReadonlyArray<CommsConversation> | null;
}

export interface CommsInboxEntry {
  readonly source: CommsSource;
  readonly conversation: CommsConversation;
}

export interface CommsInbox {
  readonly unread: Array<CommsInboxEntry>;
  /** Read conversations with a known last activity; Slack channels without one stay in their source. */
  readonly recent: Array<CommsInboxEntry>;
}

const newestFirst = (a: CommsInboxEntry, b: CommsInboxEntry) =>
  (b.conversation.lastActivity ?? "").localeCompare(a.conversation.lastActivity ?? "");

/** Every source's conversations as one list: unread first, then recent, each newest first. */
export function mergeCommsInbox(feeds: ReadonlyArray<CommsInboxFeed>): CommsInbox {
  const entries = feeds.flatMap((feed) =>
    withUnreadCounts(feed.listed ?? [], feed.unread ?? []).map((conversation): CommsInboxEntry => ({
      source: feed.source,
      conversation,
    })),
  );
  return {
    unread: entries.filter((entry) => entry.conversation.unreadCount > 0).toSorted(newestFirst),
    recent: entries
      .filter((entry) => entry.conversation.unreadCount === 0 && entry.conversation.lastActivity)
      .toSorted(newestFirst),
  };
}

const accountOf = (source: CommsSource) => source.id.slice(source.id.indexOf(":") + 1);

/**
 * A short name for each source's account, for rows in the merged list: a Gmail
 * account's domain (its full address when two share one), a Slack server's name.
 */
export function commsSourceHints(sources: ReadonlyArray<CommsSource>): Map<string, string> {
  const domainOf = (source: CommsSource) => accountOf(source).split("@").at(-1) ?? "";
  const gmail = sources.filter((source) => source.kind === "gmail");
  return new Map(
    sources.map((source) => {
      if (source.kind === "slack") return [source.id, source.name.replace(/^slack[-_ ]/i, "")];
      const domain = domainOf(source);
      const shared = gmail.filter((other) => domainOf(other) === domain).length > 1;
      return [source.id, shared ? accountOf(source) : domain];
    }),
  );
}

/** A source's own name for the inbox picker: a Gmail account's address, a Slack server's workspace. */
export function commsSourceLabel(source: CommsSource): string {
  if (source.kind === "slack") return source.name.replace(/^slack[-_ ]/i, "");
  return source.id.includes(":") ? accountOf(source) : source.name;
}
