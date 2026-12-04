// @effect-diagnostics-next-line nodeBuiltinImport:off - reads CSV fixtures synchronously at module load.
import * as NodeFS from "node:fs";

import { assert, describe, it } from "@effect/vitest";

import { csvCursor, parseCsv, parseCsvRows } from "./slackCsv.ts";
import { toConversations, toMessages, withoutViewer } from "./slackSource.ts";

const fixture = (name: string) =>
  NodeFS.readFileSync(new URL(`./fixtures/${name}.csv`, import.meta.url), "utf8");

describe("slackCsv", () => {
  it("parses quoted fields with commas, doubled quotes and newlines", () => {
    assert.deepStrictEqual(parseCsvRows('a,b,c\n1,"x, ""y""\nz",3\r\n4,,6\n'), [
      ["a", "b", "c"],
      ["1", 'x, "y"\nz', "3"],
      ["4", "", "6"],
    ]);
  });

  it("keys rows by header and reads the cursor from the last row", () => {
    const records = parseCsv(fixture("conversations_history"));
    assert.strictEqual(records.length, 3);
    assert.strictEqual(records[1]!["RealName"], "Alex Kim");
    assert.strictEqual(records[1]!["Text"], "Status:\n```\nReplied 1\nHidden 0\n```");
    assert.strictEqual(csvCursor(records), "bmV4dF90czoxNzk2MzQ1NTk3MTY2NjE5");
  });

  it("has no cursor on the last page and nothing for a header-only answer", () => {
    assert.strictEqual(csvCursor(parseCsv(fixture("conversations_replies"))), null);
    assert.deepStrictEqual(parseCsv("ChannelID,ChannelName,UnreadCount\n"), []);
    assert.deepStrictEqual(parseCsv(""), []);
  });
});

describe("slack mapping", () => {
  it("maps history oldest first, with thread parents and bot authors", () => {
    const { messages, nextCursor } = toMessages(fixture("conversations_history"));
    assert.deepStrictEqual(
      messages.map((message) => [message.author, message.threadId ?? null]),
      [
        ["Alerts", null],
        ["Alex Kim", null],
        ["Sam Rivera", "1796374683.685249"],
      ],
    );
    assert.include(messages[2]!.text, '"rules engine"');
    assert.include(messages[2]!.text, "V19 => V26");
    assert.strictEqual(nextCursor, "bmV4dF90czoxNzk2MzQ1NTk3MTY2NjE5");
  });

  it("merges unread counts into the DM list and names DMs by person", () => {
    const conversations = toConversations(
      fixture("channels_list_direct"),
      fixture("conversations_unreads"),
    );
    assert.deepStrictEqual(
      conversations.map((c) => [c.id, c.name, c.kind, c.unreadCount]),
      [
        ["D0700000003", "Sam Rivera", "dm", 0],
        ["C0700000005", "CRM rollout", "group", 0],
        ["C0700000006", "Riley Moss, Alex Kim, Sam Rivera", "group", 0],
        ["C0700000007", "Riley Moss, Jo Park", "group", 0],
        ["C0700000002", "#client-acme", "channel", 3],
        ["D0700000009", "lee", "dm", 1],
      ],
    );
    assert.strictEqual(conversations[4]!.lastActivity, "2026-12-04T07:35:43.449Z");
  });

  it("leaves the viewer out of group DM names only when every group shares them", () => {
    const group = (id: string, name: string) =>
      ({ id, name, kind: "group", unreadCount: 0, lastActivity: null, preview: null }) as const;
    const named = [
      group("C1", "Me Myself, Alex Kim, Jo Park"),
      group("C2", "Me Myself, Sam Rivera"),
      group("C3", "CRM rollout"),
    ];
    assert.deepStrictEqual(
      withoutViewer(named).map((c) => c.name),
      ["Alex Kim, Jo Park", "Sam Rivera", "CRM rollout"],
    );
    assert.deepStrictEqual(
      withoutViewer(named.slice(0, 1)).map((c) => c.name),
      ["Me Myself, Alex Kim, Jo Park"],
    );
  });
});
