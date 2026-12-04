export interface CommsTextPart {
  /** Offset of the part in the original text, unique per message. */
  readonly start: number;
  readonly text: string;
  readonly href?: string;
}

// Slack wraps links as `<url>` or `<url|label>`; plain text may carry bare URLs.
const LINK =
  /<((?:https?:\/\/|mailto:)[^|>\s]+)(?:\|([^>]*))?>|(https?:\/\/[^\s<>"]+[^\s<>".,;:!?)\]'])/g;

/** Splits message text into plain runs and links. Everything else stays as written. */
export function splitCommsText(text: string): Array<CommsTextPart> {
  const parts: Array<CommsTextPart> = [];
  let last = 0;
  for (const match of text.matchAll(LINK)) {
    if (match.index > last) parts.push({ start: last, text: text.slice(last, match.index) });
    const href = match[1] ?? match[3]!;
    parts.push({ start: match.index, text: match[2] || href, href });
    last = match.index + match[0].length;
  }
  if (last < text.length) parts.push({ start: last, text: text.slice(last) });
  return parts;
}
