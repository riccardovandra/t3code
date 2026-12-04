// @effect-diagnostics-next-line nodeBuiltinImport:off - reads text fixtures synchronously at module load.
import * as NodeFS from "node:fs";

import { assert, describe, it } from "@effect/vitest";

import {
  mailDateToIso,
  parseAddresses,
  parseMailSearch,
  parseMailThread,
  replyTo,
  toMailConversations,
  toMailMessages,
} from "./gmailText.ts";

const fixture = (name: string) =>
  NodeFS.readFileSync(new URL(`./fixtures/${name}.txt`, import.meta.url), "utf8");

const ME = "sam@me.example";

describe("gmailText", () => {
  it("parses search hits with headers and the next page token", () => {
    const page = parseMailSearch(fixture("search_gmail_messages"));
    assert.strictEqual(page.hits.length, 4);
    assert.deepStrictEqual(page.hits[1], {
      messageId: "1a233f4b1d7a2dfa",
      threadId: "1a1e86ba18db921a",
      subject: "Re: Designing the follow-up process",
      from: { name: "Ana Pinto", email: "ana.pinto@client.example" },
      date: "Wed, 2 Dec 2026 10:33:11 +1100",
    });
    assert.strictEqual(page.nextPageToken, "07144468202150340805");
    assert.deepStrictEqual(parseMailSearch("No messages found for query: 'is:unread'"), {
      hits: [],
      nextPageToken: null,
    });
  });

  it("lists one conversation per thread, named by its newest sender", () => {
    const conversations = toMailConversations(
      parseMailSearch(fixture("search_gmail_messages")).hits,
      true,
    );
    assert.deepStrictEqual(
      conversations.map((c) => [c.id, c.name, c.preview, c.unreadCount, c.lastActivity]),
      [
        [
          "1a23b8fa5c1d590b",
          "Kim Lee",
          "Time to send your November invoice",
          1,
          "2026-12-03T10:59:22.000Z",
        ],
        [
          "1a1e86ba18db921a",
          "Ana Pinto",
          "Re: Designing the follow-up process",
          1,
          "2026-12-01T23:33:11.000Z",
        ],
        ["1a1d00000000beef", "news@letters.example", null, 1, "2026-11-16T12:00:00.000Z"],
      ],
    );
    assert.isTrue(conversations.every((c) => c.kind === "mail-thread"));
  });

  it("parses a thread into messages with subject, recipients and attachments", () => {
    const thread = parseMailThread(fixture("get_gmail_thread_content"));
    assert.strictEqual(thread.subject, "Designing the follow-up process");
    const messages = toMailMessages("1a1e86ba18db921a", thread);
    assert.deepStrictEqual(
      messages.map((m) => [m.id, m.author, m.to, m.subject, m.time]),
      [
        [
          "<CAK-first@mail.gmail.com>",
          "Ana Pinto",
          "Sam Rossi, Bo Chen, sam@me.example",
          "Designing the follow-up process",
          "2026-11-17T07:31:57.000Z",
        ],
        [
          "<CAK-second@mail.gmail.com>",
          "Sam Rossi",
          "Ana Pinto",
          "Re: Designing the follow-up process",
          "2026-11-18T08:00:00.000Z",
        ],
        [
          "<CAK-third@mail.gmail.com>",
          "Ana Pinto",
          "sam@me.example",
          "Re: Designing the follow-up process",
          "2026-12-01T23:33:11.000Z",
        ],
      ],
    );
    assert.isTrue(messages[0]!.text.endsWith("[image: image.png]\n\n[attachment: image.png]"));
    assert.notInclude(messages[0]!.text, "\r");
    assert.notInclude(messages[0]!.text, "Attachment ID");
    assert.isTrue(messages[2]!.text.startsWith("Hi Sam,\n\nJust following up"));
  });

  it("splits address lists on commas outside quotes", () => {
    assert.deepStrictEqual(parseAddresses('"Doe, Jo" <jo@x.example>, b@y.example'), [
      { name: "Jo Doe", email: "jo@x.example" },
      { name: "b@y.example", email: "b@y.example" },
    ]);
    assert.deepStrictEqual(parseAddresses("[not present in Gmail response]"), []);
  });

  it("reads dates with trailing zone names", () => {
    assert.strictEqual(
      mailDateToIso("Thu, 3 Dec 2026 10:59:22 +0000 (UTC)"),
      "2026-12-03T10:59:22.000Z",
    );
    assert.isNull(mailDateToIso("not a date"));
  });

  it("replies to the latest sender with threading headers", () => {
    const thread = parseMailThread(fixture("get_gmail_thread_content"));
    assert.deepStrictEqual(replyTo(thread, ME, false), {
      to: "ana.pinto@client.example",
      cc: null,
      subject: "Re: Designing the follow-up process",
      inReplyTo: "<CAK-third@mail.gmail.com>",
      references:
        "<CAK-first@mail.gmail.com> <CAK-second@mail.gmail.com> <CAK-third@mail.gmail.com>",
    });
  });

  it("replies all to everyone on the latest message except the account", () => {
    const thread = parseMailThread(fixture("get_gmail_thread_content"));
    const first = { ...thread, messages: thread.messages.slice(0, 1) };
    const reply = replyTo(first, "SAM@me.example", true);
    assert.strictEqual(reply?.to, "ana.pinto@client.example");
    assert.strictEqual(reply?.cc, "bo@client.example");
    assert.strictEqual(reply?.subject, "Re: Designing the follow-up process");
    assert.strictEqual(reply?.references, "<CAK-first@mail.gmail.com>");
  });

  it("answers the recipients when the account sent the latest message", () => {
    const thread = parseMailThread(fixture("get_gmail_thread_content"));
    const mine = { ...thread, messages: thread.messages.slice(0, 2) };
    assert.strictEqual(replyTo(mine, ME, false)?.to, "ana.pinto@client.example");
  });
});
