import type { CommsMessage, CommsSourceKind } from "@t3tools/contracts";

import { plainCommsText } from "./commsText";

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

/** A Markdown quote an agent can read: where it came from, then each message with author and time. */
export function formatCommsHandoff(handoff: CommsHandoff): string {
  const where = `${handoff.inThread ? "Thread in " : ""}${handoff.conversationName}`;
  const lines = [`**${SOURCE_LABELS[handoff.sourceKind]} · ${handoff.sourceName} · ${where}**`];
  for (const message of handoff.messages) {
    lines.push("", `**${message.author}** · ${handoffTime(message.time, handoff.timeZone)}`);
    if (message.subject) lines.push(`Subject: ${message.subject}`);
    lines.push(...plainCommsText(message.text).split("\n"));
  }
  return lines.map((line) => (line ? `> ${line}` : ">")).join("\n");
}

/** Appends below what the user already wrote, never replacing it. */
export function appendToPrompt(prompt: string, block: string): string {
  const existing = prompt.trimEnd();
  return existing ? `${existing}\n\n${block}\n` : `${block}\n`;
}
