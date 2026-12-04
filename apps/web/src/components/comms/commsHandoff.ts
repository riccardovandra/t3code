import type { CommsMessage, CommsSourceKind } from "@t3tools/contracts";

export interface CommsHandoff {
  readonly sourceKind: CommsSourceKind;
  readonly sourceName: string;
  readonly conversationName: string;
  readonly inThread: boolean;
  readonly messages: ReadonlyArray<CommsMessage>;
}

const SOURCE_LABELS: Record<CommsSourceKind, string> = { slack: "Slack", gmail: "Gmail" };

const handoffTime = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
};

/** A Markdown quote an agent can read: where it came from, then each message with author and time. */
export function formatCommsHandoff(handoff: CommsHandoff): string {
  const where = `${handoff.inThread ? "Thread in " : ""}${handoff.conversationName}`;
  const lines = [`**${SOURCE_LABELS[handoff.sourceKind]} · ${handoff.sourceName} · ${where}**`];
  for (const message of handoff.messages) {
    lines.push("", `**${message.author}** · ${handoffTime(message.time)}`);
    if (message.subject) lines.push(`Subject: ${message.subject}`);
    lines.push(...message.text.split("\n"));
  }
  return lines.map((line) => (line ? `> ${line}` : ">")).join("\n");
}

/** Appends below what the user already wrote, never replacing it. */
export function appendToPrompt(prompt: string, block: string): string {
  const existing = prompt.trimEnd();
  return existing ? `${existing}\n\n${block}\n` : `${block}\n`;
}
