/**
 * CommsService - reads and answers chat and mail through the MCP hub's servers.
 * Each source kind implements `sourceAdapter.ts`; `commsSourcesFrom` decides
 * which hub servers are sources.
 */
import * as NodeOS from "node:os";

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
  type McpServerId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as McpServerRegistry from "../mcpHub/McpServerRegistry.ts";
import * as McpUpstreamClients from "../mcpHub/McpUpstreamClients.ts";
import { makeGmailSource } from "./gmailSource.ts";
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

const serverEnv = (server: McpServerEntry): Readonly<Record<string, string>> =>
  server.transport.type === "stdio" ? server.transport.env : {};

/** workspace-mcp with Gmail among its `--tools`, or with every tool when the flag is left out. */
const readsGmail = (server: McpServerEntry): boolean => {
  if (server.transport.type !== "stdio" || !runs(server, /(^|[/\\])workspace-mcp$/)) return false;
  const args = server.transport.args;
  return !args.includes("--tools") || args.includes("gmail");
};

/** A source plus what the service needs to reach it. */
export interface ResolvedCommsSource extends CommsSource {
  readonly serverId: McpServerId;
  readonly account?: string;
  /** Changes when the account's credentials do, such as after signing in again. */
  readonly credentialStamp?: string;
}

export interface GoogleAccount {
  readonly email: string;
  readonly credentialStamp: string;
}

/**
 * The one place that decides which hub servers are Comms sources. A Google
 * server is one source per account it holds credentials for.
 */
export const commsSourcesFrom = (
  servers: ReadonlyArray<McpServerEntry>,
  googleAccounts: (server: McpServerEntry) => ReadonlyArray<GoogleAccount> = () => [],
): Array<ResolvedCommsSource> =>
  servers.flatMap((server): Array<ResolvedCommsSource> => {
    if (!server.enabled) return [];
    if (runs(server, /(^|[/\\])slack-mcp-server$/)) {
      return [{ id: server.id, name: server.name, kind: "slack", serverId: server.id }];
    }
    if (readsGmail(server)) {
      return googleAccounts(server).map(({ email, credentialStamp }) => ({
        id: `${server.id}:${email}`,
        name: `Gmail · ${email}`,
        kind: "gmail",
        serverId: server.id,
        account: email,
        credentialStamp,
      }));
    }
    return [];
  });

const ADAPTERS: Record<CommsSourceKind, CommsSourceAdapterFactory> = {
  slack: makeSlackSource,
  gmail: makeGmailSource,
};

/** workspace-mcp reads its settings from its own environment, which inherits this server's. */
const hostEnv = (name: string): string | undefined => process.env[name] || undefined;

const GOOGLE_EMAIL = /^[^\s@/\\]+@[^\s@/\\]+\.json$/;

/**
 * The accounts workspace-mcp holds credentials for: its `USER_GOOGLE_EMAIL` when
 * set, else the `<email>.json` names in its credentials directory, resolved the
 * way it does. Only file names are read, never their contents.
 */
const listGoogleAccounts = Effect.fn("CommsService.listGoogleAccounts")(function* (
  server: McpServerEntry,
) {
  const env = serverEnv(server);
  const fromEnv = (name: string) => env[name] || hostEnv(name);
  const pinned = fromEnv("USER_GOOGLE_EMAIL");
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const home = NodeOS.homedir();
  const configured =
    fromEnv("WORKSPACE_MCP_CREDENTIALS_DIR") ?? fromEnv("GOOGLE_MCP_CREDENTIALS_DIR");
  const directory = configured
    ? configured.replace(/^~(?=$|[/\\])/, home)
    : path.join(home, ".google_workspace_mcp", "credentials");
  const names = yield* fs.readDirectory(directory).pipe(Effect.orElseSucceed(() => []));
  const emails = pinned
    ? [pinned]
    : names
        .filter((name) => GOOGLE_EMAIL.test(name))
        .map((name) => name.slice(0, -".json".length))
        .toSorted();
  return yield* Effect.forEach(emails, (email) =>
    fs.stat(path.join(directory, `${email}.json`)).pipe(
      Effect.map((info) => Option.getOrUndefined(info.mtime)?.getTime() ?? 0),
      Effect.orElseSucceed(() => "missing"),
      Effect.map((stamp): GoogleAccount => ({ email, credentialStamp: String(stamp) })),
    ),
  );
});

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
  const platform = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const caches = new Map<string, CommsSourceCache>();
  const cacheFor = (sourceId: string): CommsSourceCache => {
    let cache = caches.get(sourceId);
    if (!cache) {
      cache = { userNames: new Map() };
      caches.set(sourceId, cache);
    }
    return cache;
  };

  const listSources = Effect.gen(function* () {
    const { servers } = yield* registry.list.pipe(
      Effect.mapError((cause) => new CommsError({ reason: "unavailable", detail: cause.message })),
    );
    const accounts = new Map<string, ReadonlyArray<GoogleAccount>>();
    for (const server of servers.filter((entry) => entry.enabled && readsGmail(entry))) {
      accounts.set(
        server.id,
        yield* listGoogleAccounts(server).pipe(Effect.provideContext(platform)),
      );
    }
    return commsSourcesFrom(servers, (server) => accounts.get(server.id) ?? []);
  });

  const adapterFor = Effect.fn("CommsService.adapterFor")(function* (sourceId: string) {
    const source = (yield* listSources).find((candidate) => candidate.id === sourceId);
    if (!source) return yield* new CommsError({ reason: "not_found" });
    const cache = cacheFor(source.id);
    const stamp = source.credentialStamp;
    // An expired Google account opens a sign-in page on every call, so it is asked once.
    if (stamp !== undefined && cache.signInFailure?.stamp === stamp) {
      return yield* cache.signInFailure.error;
    }
    const session = yield* clients.open(source.serverId).pipe(Effect.mapError(commsUpstreamError));
    const adapter = ADAPTERS[source.kind](session, cache, source.account);
    const remember = <A>(effect: Effect.Effect<A, CommsError>) =>
      effect.pipe(
        Effect.tapError((error) =>
          Effect.sync(() => {
            if (stamp !== undefined && error.reason === "needs_sign_in") {
              cache.signInFailure = { stamp, error };
            }
          }),
        ),
      );
    return { adapter, remember };
  });

  const withAdapter =
    <Input extends { readonly sourceId: string }, A>(
      name: string,
      run: (adapter: CommsSourceAdapter, input: Input) => Effect.Effect<A, CommsError>,
    ) =>
    (input: Input) =>
      adapterFor(input.sourceId).pipe(
        Effect.flatMap(({ adapter, remember }) => remember(run(adapter, input))),
        Effect.withSpan(`CommsService.${name}`),
      );

  return CommsService.of({
    sources: listSources.pipe(
      Effect.map((sources) => ({
        sources: sources.map(({ id, name, kind }): CommsSource => ({ id, name, kind })),
      })),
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
