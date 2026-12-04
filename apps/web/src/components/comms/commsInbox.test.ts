import type { CommsConversation, CommsSource } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { mergeCommsInbox } from "./commsInbox";

const slack: CommsSource = { id: "slack-work", name: "slack-work", kind: "slack" };
const gmail: CommsSource = {
  id: "google:me@x.example",
  name: "Gmail · me@x.example",
  kind: "gmail",
};

const conversation = (
  id: string,
  lastActivity: string | null,
  unreadCount = 0,
  kind: CommsConversation["kind"] = "channel",
): CommsConversation => ({ id, name: id, kind, unreadCount, lastActivity, preview: null });

describe("mergeCommsInbox", () => {
  it("puts unread from every source first, then recent, each newest first", () => {
    const inbox = mergeCommsInbox([
      {
        source: slack,
        listed: [conversation("C1", null), conversation("C2", null)],
        unread: [conversation("C2", "2026-12-04T09:00:00.000Z", 3)],
      },
      {
        source: gmail,
        listed: [
          conversation("t1", "2026-12-04T10:00:00.000Z", 0, "mail-thread"),
          conversation("t2", "2026-12-03T10:00:00.000Z", 0, "mail-thread"),
        ],
        unread: [conversation("t1", "2026-12-04T10:00:00.000Z", 1, "mail-thread")],
      },
    ]);
    expect(inbox.unread.map((entry) => [entry.source.kind, entry.conversation.id])).toEqual([
      ["gmail", "t1"],
      ["slack", "C2"],
    ]);
    // A channel with no known activity is not "recent"; it stays in its own source.
    expect(inbox.recent.map((entry) => entry.conversation.id)).toEqual(["t2"]);
  });

  it("shows a source's rows as soon as it answers, while another is still loading", () => {
    const inbox = mergeCommsInbox([
      { source: slack, listed: null, unread: null },
      {
        source: gmail,
        listed: [conversation("t1", "2026-12-04T10:00:00.000Z", 0, "mail-thread")],
        unread: null,
      },
    ]);
    expect(inbox.unread).toEqual([]);
    expect(inbox.recent.map((entry) => entry.source.id)).toEqual([gmail.id]);
  });
});
