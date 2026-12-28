/**
 * Comms over workspace-mcp's (2.1.x) Gmail tools, run as an MCP server from settings.json.
 * One source per Google account the server holds credentials for; every tool
 * takes that account as `user_google_email`. Output is text; see `gmailText.ts`.
 *
 * @module comms/gmailSource
 */
import { CommsError } from "@t3tools/contracts/comms";
import * as Effect from "effect/Effect";

import {
  type MailThread,
  parseMailSearch,
  parseMailThread,
  replyTo,
  toMailConversations,
  toMailMessages,
} from "./gmailText.ts";
import { callToolText as callTool, type CommsSourceAdapterFactory } from "./sourceAdapter.ts";

const PAGE_SIZE = 30;
const MARK_READ_SCAN = 50;
// Each source bounds its own unread search so a slow one never holds up the rest,
// and under the web client's 15 s slow-request warning.
const UNREAD_TIMEOUT = "10 seconds";

export const GOOGLE_SIGN_IN_NEEDED =
  "Google sign-in has expired for this account. Sign in again through the Google MCP server (an agent can run its start_google_auth tool), then refresh.";

/**
 * workspace-mcp answers an expired account with a tool error, and opens a sign-in
 * page in the server machine's browser each time, so it reads as needs_sign_in.
 */
const callToolText = (...args: Parameters<typeof callTool>) =>
  callTool(...args).pipe(
    Effect.mapError((error) =>
      /Google Authentication Needed|ACTION REQUIRED|start_google_auth/i.test(error.detail ?? "")
        ? new CommsError({ reason: "needs_sign_in", detail: GOOGLE_SIGN_IN_NEEDED })
        : error,
    ),
  );

/** The id a send or draft tool answers with, when it names one. */
const answeredId = (text: string): string | null =>
  /\b(?:Draft|Message) ID:\s*([A-Za-z0-9_-]+)/i.exec(text)?.[1] ?? null;

export const makeGmailSource: CommsSourceAdapterFactory = (session, _cache, account) => {
  const email = account ?? "";
  const search = (query: string, pageSize = PAGE_SIZE) =>
    callToolText(session, "search_gmail_messages", {
      query,
      user_google_email: email,
      page_size: pageSize,
      include_headers: true,
    }).pipe(Effect.map(parseMailSearch));

  const readThread = (threadId: string) =>
    callToolText(session, "get_gmail_thread_content", {
      thread_id: threadId,
      user_google_email: email,
    }).pipe(Effect.map(parseMailThread));

  /** Reply fields for the thread's latest message: recipients, subject, threading headers. */
  const replyArgs = Effect.fn("GmailSource.replyArgs")(function* (
    threadId: string,
    all: boolean,
    text: string,
  ) {
    const thread: MailThread = yield* readThread(threadId);
    const reply = replyTo(thread, email, all);
    if (!reply) {
      return yield* new CommsError({
        reason: "upstream_error",
        detail: "This thread has no one to reply to.",
      });
    }
    return {
      user_google_email: email,
      thread_id: threadId,
      to: reply.to,
      ...(reply.cc ? { cc: reply.cc } : {}),
      subject: reply.subject,
      body: text,
      body_format: "plain",
      ...(reply.inReplyTo ? { in_reply_to: reply.inReplyTo } : {}),
      ...(reply.references ? { references: reply.references } : {}),
    };
  });

  const requireAccount = account
    ? Effect.void
    : Effect.fail(new CommsError({ reason: "not_found", detail: "No Google account." }));

  return {
    conversations: Effect.fn("GmailSource.conversations")(function* (input) {
      yield* requireAccount;
      if (input.unread) {
        const unread = yield* search("is:unread in:inbox").pipe(
          Effect.timeout(UNREAD_TIMEOUT),
          Effect.option,
        );
        return unread._tag === "Some"
          ? { conversations: toMailConversations(unread.value.hits, true), unreadKnown: true }
          : { conversations: [], unreadKnown: false };
      }
      const page = yield* search(input.query ? `in:inbox ${input.query}` : "in:inbox");
      return { conversations: toMailConversations(page.hits, false), unreadKnown: false };
    }),

    messages: Effect.fn("GmailSource.messages")(function* (input) {
      yield* requireAccount;
      const thread = yield* readThread(input.conversationId);
      return { messages: toMailMessages(input.conversationId, thread), nextCursor: null };
    }),

    send: Effect.fn("GmailSource.send")(function* (input) {
      yield* requireAccount;
      const args = yield* replyArgs(input.conversationId, input.replyAll === true, input.text);
      const answer = yield* callToolText(session, "send_gmail_message", args);
      return { messageId: answeredId(answer) };
    }),

    saveDraft: Effect.fn("GmailSource.saveDraft")(function* (input) {
      yield* requireAccount;
      const args = yield* replyArgs(input.conversationId, input.replyAll === true, input.text);
      const answer = yield* callToolText(session, "draft_gmail_message", args);
      return { draftId: answeredId(answer) };
    }),

    /** Thread content names no Gmail message ids, so the unread ones come from a search. */
    markRead: Effect.fn("GmailSource.markRead")(function* (input) {
      yield* requireAccount;
      const page = yield* search("is:unread", MARK_READ_SCAN);
      const unread = page.hits.filter((hit) => hit.threadId === input.conversationId);
      yield* Effect.forEach(
        unread,
        (hit) =>
          callToolText(session, "modify_gmail_message_labels", {
            user_google_email: email,
            message_id: hit.messageId,
            remove_label_ids: ["UNREAD"],
          }),
        { concurrency: 4, discard: true },
      );
    }),
  };
};
