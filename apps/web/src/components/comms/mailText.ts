import type { CommsTextPart } from "./commsText";

export interface MailBody {
  /** What the sender wrote, with attachment notes kept at the end. */
  readonly body: string;
  /** Earlier messages the reply quotes, or "" when there are none. */
  readonly quoted: string;
}

const ATTACHMENT_LINE = /^\[attachment: [^\]\n]+\]$/;
// "On Tue, 17 Nov 2026 … <a@b.example>\nwrote:" wraps over up to three lines.
const ATTRIBUTION = /^On [^\n]+(?:\n[^\n]+){0,2}?\s*wrote:[ \t]*$/m;
const FORWARDED = /^-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}\s*$/im;

/** Splits a reply into what the sender wrote and the quoted history below it. */
export function splitQuotedMail(text: string): MailBody {
  const lines = text.split("\n");
  let end = lines.length;
  while (end > 0 && (ATTACHMENT_LINE.test(lines[end - 1]!) || !lines[end - 1]!.trim())) end -= 1;
  const attachments = lines.slice(end).filter((line) => line.trim());
  const content = lines.slice(0, end).join("\n");

  const cut = [ATTRIBUTION, FORWARDED]
    .map((pattern) => pattern.exec(content)?.index)
    .filter((index): index is number => index !== undefined)
    .reduce((first, index) => Math.min(first, index), content.length);
  const above = content.slice(0, cut).split("\n");
  const kept = above
    .filter((line) => !line.startsWith(">"))
    .join("\n")
    .trim();
  const quoted = [
    ...above.filter((line) => line.startsWith(">")),
    ...(cut < content.length ? [content.slice(cut).trim()] : []),
  ];
  // A message that is all quote shows in full rather than empty.
  if (!kept) return { body: text.trim(), quoted: "" };
  return {
    body: [kept, ...attachments].join("\n\n").trim(),
    quoted: quoted.join("\n").trim(),
  };
}

const MAIL_LINK = /<?(?<url>(?:https?:\/\/|mailto:)[^\s<>"]+[^\s<>".,;:!?)\]'])>?/g;

/** Plain mail text with its URLs as links; mail has no markup to resolve. */
export function splitMailText(text: string): Array<CommsTextPart> {
  const parts: Array<CommsTextPart> = [];
  let last = 0;
  for (const match of text.matchAll(MAIL_LINK)) {
    const url = match.groups!.url!;
    if (match.index > last) parts.push({ start: last, text: text.slice(last, match.index) });
    parts.push({ start: match.index, text: url.replace(/^mailto:/, ""), href: url });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ start: last, text: text.slice(last) });
  return parts;
}
