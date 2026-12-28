import type { CommsMessage, CommsSourceKind } from "@t3tools/contracts/comms";

import { plainCommsText } from "./commsText";
import { splitQuotedMail } from "./mailText";

export interface CommsHandoff {
  readonly sourceKind: CommsSourceKind;
  readonly sourceName: string;
  readonly conversationName: string;
  readonly inThread: boolean;
  readonly messages: ReadonlyArray<CommsMessage>;
  /** Defaults to the viewer's own time zone, as the panel shows times. */
  readonly timeZone?: string;
}

const SOURCE_LABELS: Record<CommsSourceKind, string> = { slack: "Slack", gmail: "Gmail" };

const handoffTime = (iso: string, timeZone: string | undefined): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      ...(timeZone ? { timeZone } : {}),
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZoneName: "short",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute} ${parts.timeZoneName}`;
};

const baseSubject = (subject: string) => subject.replace(/^(?:\s*(?:re|fwd?|aw|sv):\s*)+/i, "");

/**
 * A Markdown quote an agent can read: where it came from, then each message with
 * author and time. Mail names its subject once (again only when it changes),
 * lists recipients, and leaves out the quoted history every reply repeats.
 */
export function formatCommsHandoff(handoff: CommsHandoff): string {
  const label = SOURCE_LABELS[handoff.sourceKind];
  const source = handoff.sourceName.startsWith(label)
    ? handoff.sourceName
    : `${label} · ${handoff.sourceName}`;
  const where = `${handoff.inThread ? "Thread in " : ""}${handoff.conversationName}`;
  const lines = [`**${source} · ${where}**`];
  let subject = handoff.sourceKind === "gmail" ? baseSubject(handoff.conversationName) : "";
  for (const message of handoff.messages) {
    lines.push("", `**${message.author}** · ${handoffTime(message.time, handoff.timeZone)}`);
    if (message.to) lines.push(`To: ${message.to}`);
    if (message.subject && baseSubject(message.subject) !== subject) {
      subject = baseSubject(message.subject);
      lines.push(`Subject: ${message.subject}`);
    }
    const text =
      handoff.sourceKind === "gmail"
        ? splitQuotedMail(message.text).body.replace(/\n{3,}/g, "\n\n")
        : plainCommsText(message.text);
    lines.push(...text.split("\n"));
  }
  return lines.map((line) => (line ? `> ${line}` : ">")).join("\n");
}

/** Appends below what the user already wrote, never replacing it. */
export function appendToPrompt(prompt: string, block: string): string {
  const existing = prompt.trimEnd();
  return existing ? `${existing}\n\n${block}\n` : `${block}\n`;
}
