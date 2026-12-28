/**
 * The seam every Comms source implements: `slackSource.ts` and `gmailSource.ts`.
 *
 * @module comms/sourceAdapter
 */
import {
  CommsError,
  type CommsConversationsInput,
  type CommsConversationsResult,
  type CommsMarkReadInput,
  type CommsMessagesInput,
  type CommsMessagesResult,
  type CommsSaveDraftInput,
  type CommsSaveDraftResult,
  type CommsSendInput,
  type CommsSendResult,
} from "@t3tools/contracts/comms";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as ConfiguredMcpClients from "../mcp/ConfiguredMcpClients.ts";

export interface CommsSourceAdapter {
  readonly conversations: (
    input: CommsConversationsInput,
  ) => Effect.Effect<CommsConversationsResult, CommsError>;
  readonly messages: (input: CommsMessagesInput) => Effect.Effect<CommsMessagesResult, CommsError>;
  readonly send: (input: CommsSendInput) => Effect.Effect<CommsSendResult, CommsError>;
  /** Sources without drafts leave this out; the service answers `send_disabled`. */
  readonly saveDraft?: (
    input: CommsSaveDraftInput,
  ) => Effect.Effect<CommsSaveDraftResult, CommsError>;
  readonly markRead: (input: CommsMarkReadInput) => Effect.Effect<void, CommsError>;
}

/** Lives as long as the server, one per source; adapters are rebuilt per request. */
export interface CommsSourceCache {
  /** Person ids to display names, filled as messages name them. */
  readonly userNames: Map<string, string>;
  /**
   * The sign-in failure a source last answered, with its credential stamp. Until
   * the stamp changes (the account signs in again), calls fail fast with it.
   */
  signInFailure?: { readonly stamp: string; readonly error: CommsError };
}

export type CommsSourceAdapterFactory = (
  session: ConfiguredMcpClients.ConfiguredMcpSession,
  cache: CommsSourceCache,
  /** The account a multi-account server reads for this source, such as a Google address. */
  account: string | undefined,
) => CommsSourceAdapter;

export const commsUpstreamError = (error: ConfiguredMcpClients.ConfiguredMcpError): CommsError => {
  switch (error.reason) {
    case "not_found":
    case "disabled":
    case "needs_sign_in":
    case "unavailable":
      return new CommsError({ reason: error.reason });
    case "rejected_credential":
      return new CommsError({ reason: "needs_sign_in" });
    case "upstream_error":
      return new CommsError({ reason: "upstream_error", detail: upstreamDetail(error) });
  }
};

const upstreamDetail = (error: ConfiguredMcpClients.ConfiguredMcpError): string => {
  const cause = error.cause;
  return cause instanceof Error ? cause.message.slice(0, 300) : error.message;
};

const ToolList = Schema.Struct({
  tools: Schema.Array(Schema.Struct({ name: Schema.String })),
});
const ToolResult = Schema.Struct({
  isError: Schema.optional(Schema.Boolean),
  content: Schema.optional(
    Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optional(Schema.String) })),
  ),
});
const decodeToolList = Schema.decodeUnknownEffect(ToolList);
const decodeToolResult = Schema.decodeUnknownEffect(ToolResult);

const unexpected = (detail: string) => () => new CommsError({ reason: "upstream_error", detail });

export const listToolNames = (
  session: ConfiguredMcpClients.ConfiguredMcpSession,
): Effect.Effect<ReadonlySet<string>, CommsError> =>
  session.request("tools/list", {}).pipe(
    Effect.mapError(commsUpstreamError),
    Effect.flatMap((listed) =>
      decodeToolList(listed).pipe(Effect.mapError(unexpected("unexpected tool list"))),
    ),
    Effect.map((listed) => new Set(listed.tools.map((tool) => tool.name))),
  );

/** A tool's text output. A tool-level error fails with its text as the detail. */
export const callToolText = (
  session: ConfiguredMcpClients.ConfiguredMcpSession,
  name: string,
  args: Record<string, unknown>,
): Effect.Effect<string, CommsError> =>
  session.request("tools/call", { name, arguments: args }).pipe(
    Effect.mapError(commsUpstreamError),
    Effect.flatMap((reply) =>
      decodeToolResult(reply).pipe(Effect.mapError(unexpected("unexpected tool result"))),
    ),
    Effect.flatMap((result) => {
      const text = (result.content ?? []).map((part) => part.text ?? "").join("\n");
      return result.isError
        ? Effect.fail(
            new CommsError({ reason: "upstream_error", detail: text.trim().slice(0, 300) }),
          )
        : Effect.succeed(text);
    }),
  );
