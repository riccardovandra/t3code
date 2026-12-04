import * as Schema from "effect/Schema";

import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

// Comms reads and answers chat and mail beside a thread. Each source is an MCP
// hub server, so the server holds every credential and the client sees only
// these source-agnostic shapes.

export const CommsSourceKind = Schema.Literals(["slack", "gmail"]);
export type CommsSourceKind = typeof CommsSourceKind.Type;

/** A hub server's id, or `<serverId>:<account>` when one server reads several accounts. */
export const CommsSourceId = TrimmedNonEmptyString.check(Schema.isMaxLength(400));
export type CommsSourceId = typeof CommsSourceId.Type;

export const CommsSource = Schema.Struct({
  id: CommsSourceId,
  name: Schema.String,
  kind: CommsSourceKind,
});
export type CommsSource = typeof CommsSource.Type;

const CommsConversationId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const CommsMessageId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const CommsCursor = TrimmedNonEmptyString.check(Schema.isMaxLength(2048));

export const CommsConversationKind = Schema.Literals(["channel", "dm", "group", "mail-thread"]);
export type CommsConversationKind = typeof CommsConversationKind.Type;

export const CommsConversation = Schema.Struct({
  id: CommsConversationId,
  name: Schema.String,
  kind: CommsConversationKind,
  unreadCount: NonNegativeInt,
  /** ISO time of the latest message, when the source reports it. */
  lastActivity: Schema.NullOr(Schema.String),
  preview: Schema.NullOr(Schema.String),
});
export type CommsConversation = typeof CommsConversation.Type;

export const CommsMessage = Schema.Struct({
  id: CommsMessageId,
  /** The thread this message belongs to. Equal to `id` on a message that starts a thread. */
  threadId: Schema.optional(CommsMessageId),
  author: Schema.String,
  text: Schema.String,
  /** ISO time. */
  time: Schema.String,
  replyCount: Schema.optional(NonNegativeInt),
  permalink: Schema.optional(Schema.String),
  // Mail only (filled by the Gmail source).
  subject: Schema.optional(Schema.String),
  to: Schema.optional(Schema.String),
});
export type CommsMessage = typeof CommsMessage.Type;

export const CommsSourcesResult = Schema.Struct({ sources: Schema.Array(CommsSource) });
export type CommsSourcesResult = typeof CommsSourcesResult.Type;

export const CommsConversationsInput = Schema.Struct({
  sourceId: CommsSourceId,
  /** Find conversations by name beyond the first page. Results carry no unread counts. */
  query: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(200))),
  /**
   * Only the conversations with unread messages, with their counts. Sources can be
   * slow to scan, so clients load this beside the plain list rather than before it.
   */
  unread: Schema.optional(Schema.Boolean),
});
export type CommsConversationsInput = typeof CommsConversationsInput.Type;

export const CommsConversationsResult = Schema.Struct({
  conversations: Schema.Array(CommsConversation),
  /** True only on an `unread` request the source answered in time; otherwise every count is 0. */
  unreadKnown: Schema.Boolean,
});
export type CommsConversationsResult = typeof CommsConversationsResult.Type;

export const CommsMessagesInput = Schema.Struct({
  sourceId: CommsSourceId,
  conversationId: CommsConversationId,
  /** Read this thread instead of the conversation's history. */
  threadId: Schema.optional(CommsMessageId),
  /** `nextCursor` from the previous page, to read older messages. */
  cursor: Schema.optional(CommsCursor),
});
export type CommsMessagesInput = typeof CommsMessagesInput.Type;

export const CommsMessagesResult = Schema.Struct({
  /** Oldest first. */
  messages: Schema.Array(CommsMessage),
  nextCursor: Schema.NullOr(Schema.String),
});
export type CommsMessagesResult = typeof CommsMessagesResult.Type;

const CommsText = TrimmedNonEmptyString.check(Schema.isMaxLength(40_000));

export const CommsSendInput = Schema.Struct({
  sourceId: CommsSourceId,
  conversationId: CommsConversationId,
  threadId: Schema.optional(CommsMessageId),
  text: CommsText,
  /** Mail only: answer everyone on the thread, not just the sender. */
  replyAll: Schema.optional(Schema.Boolean),
});
export type CommsSendInput = typeof CommsSendInput.Type;

export const CommsSendResult = Schema.Struct({ messageId: Schema.NullOr(Schema.String) });
export type CommsSendResult = typeof CommsSendResult.Type;

export const CommsSaveDraftInput = Schema.Struct({
  sourceId: CommsSourceId,
  conversationId: CommsConversationId,
  threadId: Schema.optional(CommsMessageId),
  text: CommsText,
  replyAll: Schema.optional(Schema.Boolean),
});
export type CommsSaveDraftInput = typeof CommsSaveDraftInput.Type;

export const CommsSaveDraftResult = Schema.Struct({ draftId: Schema.NullOr(Schema.String) });
export type CommsSaveDraftResult = typeof CommsSaveDraftResult.Type;

export const CommsMarkReadInput = Schema.Struct({
  sourceId: CommsSourceId,
  conversationId: CommsConversationId,
  /** Mark read up to this message. Omitted marks the whole conversation read. */
  upToMessageId: Schema.optional(CommsMessageId),
});
export type CommsMarkReadInput = typeof CommsMarkReadInput.Type;

export const CommsMarkReadResult = Schema.Struct({});
export type CommsMarkReadResult = typeof CommsMarkReadResult.Type;

export const CommsErrorReason = Schema.Literals([
  "not_found",
  "disabled",
  "needs_sign_in",
  "unavailable",
  "send_disabled",
  "upstream_error",
]);
export type CommsErrorReason = typeof CommsErrorReason.Type;

export class CommsError extends Schema.TaggedError<CommsError>()("CommsError", {
  reason: CommsErrorReason,
  detail: Schema.optional(Schema.String),
}) {
  override get message(): string {
    switch (this.reason) {
      case "not_found":
        return "That source is no longer connected. Check Settings → MCP servers.";
      case "disabled":
        return "That source is turned off in Settings → MCP servers.";
      case "needs_sign_in":
        return this.detail ?? "That source needs sign-in in Settings → MCP servers.";
      case "unavailable":
        return "Could not reach that source. Try again.";
      case "send_disabled":
        return this.detail ?? "Sending is off for this connection.";
      case "upstream_error":
        return `The source returned an error${this.detail ? ` (${this.detail})` : ""}.`;
    }
  }
}
