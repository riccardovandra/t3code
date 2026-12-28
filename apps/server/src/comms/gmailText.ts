/**
 * Parsers for workspace-mcp's (2.1.x) Gmail tools, which answer in formatted
 * text rather than JSON. Fixtures beside the tests hold trimmed real output.
 *
 * @module comms/gmailText
 */
import type { CommsConversation, CommsMessage } from "@t3tools/contracts/comms";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";

export interface MailAddress {
  readonly name: string;
  readonly email: string;
}

export interface MailSearchHit {
  readonly messageId: string;
  readonly threadId: string;
  readonly subject: string;
  readonly from: MailAddress | null;
  readonly date: string | null;
}

export interface MailMessage {
  readonly messageId: string | null;
  readonly from: MailAddress | null;
  readonly to: ReadonlyArray<MailAddress>;
  readonly cc: ReadonlyArray<MailAddress>;
  readonly date: string | null;
  readonly subject: string;
  readonly references: string | null;
  readonly body: string;
  readonly attachments: ReadonlyArray<string>;
}

export interface MailThread {
  readonly subject: string;
  readonly messages: ReadonlyArray<MailMessage>;
}

/** RFC 2822 dates (`Wed, 2 Dec 2026 10:33:11 +1100`) to ISO, or null. */
export const mailDateToIso = (date: string | null): string | null => {
  if (!date) return null;
  // Gmail appends zone names some parsers reject: `+0000 (UTC)`.
  const parsed = DateTime.make(date.replace(/\s*\([^)]*\)\s*$/, ""));
  return Option.isSome(parsed) ? DateTime.formatIso(parsed.value) : null;
};

/** Splits a header on the commas between addresses, not those inside quotes. */
export const parseAddresses = (header: string | undefined): Array<MailAddress> => {
  if (!header || header.startsWith("[not present")) return [];
  const parts: Array<string> = [];
  let current = "";
  let quoted = false;
  let angled = false;
  for (const char of header) {
    if (char === '"') quoted = !quoted;
    else if (char === "<") angled = true;
    else if (char === ">") angled = false;
    if (char === "," && !quoted && !angled) {
      parts.push(current);
      current = "";
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts.flatMap((part) => {
    const address = parseAddress(part);
    return address ? [address] : [];
  });
};

const parseAddress = (part: string): MailAddress | null => {
  const trimmed = part.trim();
  if (!trimmed) return null;
  const angled = /^(.*?)<([^>]+)>\s*$/.exec(trimmed);
  const email = (angled ? angled[2]! : trimmed).trim();
  const name = (angled?.[1] ?? "")
    .trim()
    .replace(/^"(.*)"$/, "$1")
    .trim();
  return { name: name ? readableName(name) : email, email };
};

/** `Pinto, Ana` reads as `Ana Pinto`, as mail clients show it. */
const readableName = (name: string): string => {
  const reversed = /^([^,\s]+),\s*(.+)$/.exec(name);
  return reversed ? `${reversed[2]} ${reversed[1]}` : name;
};

const headerValue = (block: string, name: string): string | undefined => {
  const match = new RegExp(`^\\s*${name}: ?(.*)$`, "m").exec(block);
  return match ? match[1]!.trim() : undefined;
};

export interface MailSearchPage {
  readonly hits: Array<MailSearchHit>;
  readonly nextPageToken: string | null;
}

/** `search_gmail_messages` with `include_headers`: one numbered block per message. */
export const parseMailSearch = (text: string): MailSearchPage => {
  const blocks = text.split(/^\s*\d+\.\s+(?=Message ID:)/m).slice(1);
  const hits = blocks.flatMap((block): Array<MailSearchHit> => {
    const messageId = headerValue(block, "Message ID");
    const threadId = headerValue(block, "Thread ID");
    if (!messageId || !threadId) return [];
    return [
      {
        messageId,
        threadId,
        subject: headerValue(block, "Subject") ?? "",
        from: parseAddresses(headerValue(block, "From"))[0] ?? null,
        date: headerValue(block, "Date") ?? null,
      },
    ];
  });
  const nextPageToken = /page_token='([^']+)'/.exec(text)?.[1] ?? null;
  return { hits, nextPageToken };
};

const NO_SUBJECT = /^\(no subject\)$/i;

/** One conversation per thread; search answers newest first, so the first hit names it. */
export const toMailConversations = (
  hits: ReadonlyArray<MailSearchHit>,
  unread: boolean,
): Array<CommsConversation> => {
  const byThread = new Map<string, CommsConversation>();
  for (const hit of hits) {
    if (byThread.has(hit.threadId)) continue;
    byThread.set(hit.threadId, {
      id: hit.threadId,
      name: hit.from?.name ?? "Unknown sender",
      kind: "mail-thread",
      unreadCount: unread ? 1 : 0,
      lastActivity: mailDateToIso(hit.date),
      preview: hit.subject && !NO_SUBJECT.test(hit.subject) ? hit.subject : null,
    });
  }
  return [...byThread.values()];
};

/** `get_gmail_thread_content` in its default text format. */
export const parseMailThread = (text: string): MailThread => {
  const normalized = text.replaceAll("\r\n", "\n");
  const [prelude = "", ...blocks] = normalized.split(/^=== Message \d+ ===\n/m);
  const threadSubject = headerValue(prelude, "Subject") ?? "";
  const messages = blocks.map((block): MailMessage => {
    const split = block.indexOf("\n\n");
    const headers = split === -1 ? block : block.slice(0, split);
    let body = split === -1 ? "" : block.slice(split + 2);
    let attachments: Array<string> = [];
    const attachmentsAt = body.lastIndexOf("\n--- ATTACHMENTS ---\n");
    if (attachmentsAt !== -1) {
      attachments = [...body.slice(attachmentsAt).matchAll(/^\d+\.\s+(.+?)\s+\([^)]*\)\s*$/gm)].map(
        (match) => match[1]!,
      );
      body = body.slice(0, attachmentsAt);
    }
    return {
      messageId: headerValue(headers, "Message-ID") ?? null,
      from: parseAddresses(headerValue(headers, "From"))[0] ?? null,
      to: parseAddresses(headerValue(headers, "To")),
      cc: parseAddresses(headerValue(headers, "Cc")),
      date: headerValue(headers, "Date") ?? null,
      subject: headerValue(headers, "Subject") ?? threadSubject,
      references: headerValue(headers, "References") ?? null,
      body: body.trim(),
      attachments,
    };
  });
  return { subject: threadSubject, messages };
};

const recipientNames = (message: MailMessage): string =>
  [...message.to, ...message.cc].map((address) => address.name).join(", ");

export const toMailMessages = (threadId: string, thread: MailThread): Array<CommsMessage> =>
  thread.messages.map((message, index): CommsMessage => {
    const to = recipientNames(message);
    return {
      id: message.messageId ?? `${threadId}:${index}`,
      author: message.from?.name ?? "Unknown sender",
      text: [message.body, ...message.attachments.map((name) => `[attachment: ${name}]`)]
        .filter(Boolean)
        .join("\n\n"),
      time: mailDateToIso(message.date) ?? "",
      subject: message.subject || thread.subject,
      ...(to ? { to } : {}),
    };
  });

export interface MailReply {
  readonly to: string;
  readonly cc: string | null;
  readonly subject: string;
  readonly inReplyTo: string | null;
  readonly references: string | null;
}

const sameEmail = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/**
 * Who a reply goes to: the latest message's sender, or its recipients when the
 * account sent it. Reply all adds everyone else on that message as Cc.
 */
export const replyTo = (thread: MailThread, account: string, all: boolean): MailReply | null => {
  const latest = thread.messages.at(-1);
  if (!latest?.from) return null;
  const fromMe = sameEmail(latest.from.email, account);
  const to = fromMe ? latest.to.filter((a) => !sameEmail(a.email, account)) : [latest.from];
  if (to.length === 0) return null;
  const toEmails = to.map((a) => a.email);
  const cc = all
    ? [
        ...new Set(
          [...latest.to, ...latest.cc]
            .map((a) => a.email)
            .filter(
              (email) =>
                !sameEmail(email, account) && !toEmails.some((taken) => sameEmail(taken, email)),
            ),
        ),
      ]
    : [];
  const subject = latest.subject || thread.subject;
  return {
    to: toEmails.join(", "),
    cc: cc.length > 0 ? cc.join(", ") : null,
    subject: /^re:/i.test(subject) ? subject : `Re: ${subject}`,
    inReplyTo: latest.messageId,
    references:
      [latest.references, latest.messageId].filter((part): part is string => !!part).join(" ") ||
      null,
  };
};
