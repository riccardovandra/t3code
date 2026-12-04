/**
 * CommsService - reads and answers chat and mail through the MCP hub's servers.
 * Owner seam for slice S2: Gmail adds detection to `commsSourcesFrom` and a
 * `gmail` entry to `ADAPTERS`, implementing `sourceAdapter.ts`.
 */
import {
  CommsError,
  type CommsConversationsInput,
  type CommsConversationsResult,
  type CommsMarkReadInput,
  type CommsMarkReadResult,
  type CommsMessagesInput,
  type CommsMessagesResult,
  type CommsSaveDraftInput,
  type CommsSaveDraftResult,
  type CommsSendInput,
  type CommsSendResult,
  type CommsSource,
  type CommsSourceKind,
  type CommsSourcesResult,
  type McpServerEntry,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpServerRegistry from "../mcpHub/McpServerRegistry.ts";
import * as McpUpstreamClients from "../mcpHub/McpUpstreamClients.ts";
import { makeSlackSource } from "./slackSource.ts";
import {
  type CommsSourceAdapter,
  type CommsSourceAdapterFactory,
  type CommsSourceCache,
  commsUpstreamError,
} from "./sourceAdapter.ts";

const runs = (server: McpServerEntry, pattern: RegExp): boolean =>
  server.transport.type === "stdio" &&
  [server.transport.command, ...server.transport.args].some((part) => pattern.test(part));

/** The one place that decides which hub servers are Comms sources. */
export const commsSourcesFrom = (servers: ReadonlyArray<McpServerEntry>): Array<CommsSource> =>
  servers.flatMap((server): Array<CommsSource> => {
    if (!server.enabled) return [];
    if (runs(server, /(^|[/\\])slack-mcp-server$/)) {
      return [{ id: server.id, name: server.name, kind: "slack" }];
    }
    // Slice S2 detects workspace-mcp servers with Gmail tools here.
    return [];
  });

const ADAPTERS: Partial<Record<CommsSourceKind, CommsSourceAdapterFactory>> = {
  slack: makeSlackSource,
};

export class CommsService extends Context.Service<
  CommsService,
  {
    readonly sources: Effect.Effect<CommsSourcesResult, CommsError>;
    readonly conversations: (
      input: CommsConversationsInput,
    ) => Effect.Effect<CommsConversationsResult, CommsError>;
    readonly messages: (
      input: CommsMessagesInput,
    ) => Effect.Effect<CommsMessagesResult, CommsError>;
    readonly send: (input: CommsSendInput) => Effect.Effect<CommsSendResult, CommsError>;
    readonly saveDraft: (
      input: CommsSaveDraftInput,
    ) => Effect.Effect<CommsSaveDraftResult, CommsError>;
    readonly markRead: (
      input: CommsMarkReadInput,
    ) => Effect.Effect<CommsMarkReadResult, CommsError>;
  }
>()("t3/comms/CommsService") {}

const make = Effect.gen(function* () {
  const registry = yield* McpServerRegistry.McpServerRegistry;
  const clients = yield* McpUpstreamClients.McpUpstreamClients;
  const caches = new Map<string, CommsSourceCache>();
  const cacheFor = (sourceId: string): CommsSourceCache => {
    let cache = caches.get(sourceId);
    if (!cache) {
      cache = { userNames: new Map() };
      caches.set(sourceId, cache);
    }
    return cache;
  };

  const listSources = registry.list.pipe(
    Effect.mapError((cause) => new CommsError({ reason: "unavailable", detail: cause.message })),
    Effect.map(({ servers }) => commsSourcesFrom(servers)),
  );

  const adapterFor = Effect.fn("CommsService.adapterFor")(function* (sourceId: string) {
    const source = (yield* listSources).find((candidate) => candidate.id === sourceId);
    const factory = source && ADAPTERS[source.kind];
    if (!source || !factory) return yield* new CommsError({ reason: "not_found" });
    const session = yield* clients.open(source.id).pipe(Effect.mapError(commsUpstreamError));
    return factory(session, cacheFor(source.id));
  });

  const withAdapter =
    <Input extends { readonly sourceId: string }, A>(
      name: string,
      run: (adapter: CommsSourceAdapter, input: Input) => Effect.Effect<A, CommsError>,
    ) =>
    (input: Input) =>
      adapterFor(input.sourceId).pipe(
        Effect.flatMap((adapter) => run(adapter, input)),
        Effect.withSpan(`CommsService.${name}`),
      );

  return CommsService.of({
    sources: listSources.pipe(
      Effect.map((sources) => ({ sources })),
      Effect.withSpan("CommsService.sources"),
    ),
    conversations: withAdapter("conversations", (adapter, input) => adapter.conversations(input)),
    messages: withAdapter("messages", (adapter, input) => adapter.messages(input)),
    send: withAdapter("send", (adapter, input) => adapter.send(input)),
    saveDraft: withAdapter("saveDraft", (adapter, input) =>
      adapter.saveDraft
        ? adapter.saveDraft(input)
        : Effect.fail(
            new CommsError({
              reason: "send_disabled",
              detail: "Drafts are not supported for this source.",
            }),
          ),
    ),
    markRead: withAdapter("markRead", (adapter, input) =>
      adapter.markRead(input).pipe(Effect.as({})),
    ),
  });
});

export const layer = Layer.effect(CommsService, make);
