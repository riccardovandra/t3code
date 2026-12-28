/**
 * Fork: clients T3 itself opens to settings.json MCP servers (Comms, Docs Cloud), one per name,
 * reconnected when its settings change and closed when idle. HTTP adds the sign-in T3 holds in
 * the `McpClientOAuth` store the gateway uses.
 */
import {
  mcpServerVariableRecord,
  type McpServerConfig,
  type McpServerName,
  type ResolvedMcpServer,
} from "@t3tools/contracts/agentTools";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  getDefaultEnvironment,
  StdioClientTransport,
} from "@modelcontextprotocol/sdk/client/stdio.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Transport } from "@modelcontextprotocol/sdk/shared/transport.js";
import {
  ErrorCode,
  type Implementation,
  McpError,
  type Result,
  ResultSchema,
  type ServerCapabilities,
} from "@modelcontextprotocol/sdk/types.js";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Function from "effect/Function";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import packageJson from "../../package.json" with { type: "json" };
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import { expandEnvironmentReferences } from "./mcpEnvironmentReferences.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";

const FAILURE_MESSAGES = {
  not_found: "That MCP server is not in Settings → Tools.",
  disabled: "That MCP server is turned off in Settings → Tools.",
  needs_sign_in: "That MCP server needs a credential T3 Code doesn't have.",
  rejected_credential: "That MCP server rejected the stored credential.",
  unavailable: "Could not connect to that MCP server.",
  upstream_error: "That MCP server returned an error.",
} as const;
type FailureReason = keyof typeof FAILURE_MESSAGES;

export class ConfiguredMcpError extends Schema.TaggedError<ConfiguredMcpError>()(
  "ConfiguredMcpError",
  {
    server: Schema.String,
    reason: Schema.Literals(Object.keys(FAILURE_MESSAGES) as Array<FailureReason>),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    return FAILURE_MESSAGES[this.reason];
  }
}

/** A server from settings.json, secrets materialized. */
export interface ConfiguredMcpServer {
  readonly name: McpServerName;
  readonly enabled: boolean;
  readonly transport: McpServerConfig["transport"];
}

export interface ConfiguredMcpSession {
  readonly capabilities: ServerCapabilities;
  readonly serverInfo: Implementation | undefined;
  readonly instructions: string | undefined;
  /** Server JSON-RPC errors fail with reason `upstream_error` and the `McpError` as cause. */
  readonly request: (
    method: string,
    params: Record<string, unknown> | undefined,
  ) => Effect.Effect<Result, ConfiguredMcpError>;
}

export class ConfiguredMcpClients extends Context.Service<
  ConfiguredMcpClients,
  {
    /** The environment's servers in settings.json, by name, enabled or not. */
    readonly servers: Effect.Effect<ReadonlyArray<ConfiguredMcpServer>, ConfiguredMcpError>;
    /** A client to the enabled server with this name, connecting on first use. */
    readonly open: (name: string) => Effect.Effect<ConfiguredMcpSession, ConfiguredMcpError>;
  }
>()("t3/mcp/ConfiguredMcpClients") {}

/** Long tool calls, such as document generation, outlast the SDK's 60 second default. */
const REQUEST_TIMEOUT_MS = 10 * 60_000;
const IDLE_CLOSE_MS = 10 * 60_000;

interface Entry {
  /** The settings the client connected with; other settings get a new client. */
  readonly fingerprint: string;
  readonly client: Deferred.Deferred<Client, ConfiguredMcpError>;
  connected: Client | undefined;
  lastUsedAt: number;
  active: number;
}

const authFailure = (server: ResolvedMcpServer, cause: unknown): FailureReason | undefined => {
  if (!(cause instanceof StreamableHTTPError) || (cause.code !== 401 && cause.code !== 403)) {
    return undefined;
  }
  return server.transport.type === "http" && server.transport.headers.length > 0
    ? "rejected_credential"
    : "needs_sign_in";
};

/**
 * Adds T3's sign-in per request, so a pooled client follows refreshes and sign-outs; on a 401 it
 * refreshes once, as the gateway does, since the server may have revoked the token early.
 */
const signedInFetch =
  (oauth: McpClientOAuth.McpClientOAuth["Service"], server: ResolvedMcpServer): typeof fetch =>
  async (input, init) => {
    const send = (token: string) => {
      const headers = new Headers(init?.headers);
      headers.set("Authorization", `Bearer ${token}`);
      // @effect-diagnostics-next-line globalFetch:off - the MCP SDK transport takes a fetch function.
      return fetch(input, { ...init, headers });
    };
    const token = await Effect.runPromise(oauth.accessToken(server));
    // @effect-diagnostics-next-line globalFetch:off - the MCP SDK transport takes a fetch function.
    if (token === undefined) return fetch(input, init);
    const response = await send(token);
    if (response.status !== 401) return response;
    const next = await Effect.runPromise(oauth.accessToken(server, token));
    if (next === undefined || next === token) return response;
    await response.body?.cancel().catch(() => undefined);
    return send(next);
  };

const make = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService;
  const environment = yield* HostProcess.Environment;
  const oauth = yield* Effect.serviceOption(McpClientOAuth.McpClientOAuth);
  const scope = yield* Effect.scope;
  const entries = new Map<string, Entry>();

  const servers: ConfiguredMcpClients["Service"]["servers"] = settings.getSettings.pipe(
    Effect.map((current) =>
      Object.entries(current.mcpServers).map(([name, server]) => ({
        name: name as McpServerName,
        enabled: server.enabled,
        transport: server.transport,
      })),
    ),
    Effect.mapError(
      (cause) => new ConfiguredMcpError({ server: "settings", reason: "unavailable", cause }),
    ),
  );

  const closeClient = (client: Client) =>
    Effect.promise(() => client.close().catch(() => undefined));

  const drop = Effect.fn("ConfiguredMcpClients.drop")(function* (name: string, entry: Entry) {
    if (entries.get(name) !== entry) return;
    entries.delete(name);
    if (entry.connected !== undefined) yield* closeClient(entry.connected);
  });

  const connect = Effect.fn("ConfiguredMcpClients.connect")(function* (server: ResolvedMcpServer) {
    const fail = (reason: FailureReason, cause?: unknown) =>
      new ConfiguredMcpError({
        server: server.name,
        reason,
        ...(cause === undefined ? {} : { cause }),
      });
    const { transport } = server;
    const sdkTransport =
      transport.type === "http"
        ? new StreamableHTTPClientTransport(new URL(transport.url), {
            requestInit: { headers: mcpServerVariableRecord(transport.headers) },
            // A sign-in goes only where the gateway would send it: HTTPS, or HTTP to this machine.
            ...(Option.isSome(oauth) && parseCredentialDestination(transport.url) !== undefined
              ? { fetch: signedInFetch(oauth.value, server) }
              : {}),
          })
        : new StdioClientTransport({
            command: transport.command,
            args: [...transport.args],
            // Only the SDK's safe defaults, so T3's own environment stays out of the child.
            env: { ...getDefaultEnvironment(), ...mcpServerVariableRecord(transport.env) },
            stderr: "ignore",
          });
    const client = new Client({ name: "t3-code", version: packageJson.version });
    yield* Effect.tryPromise({
      // The SDK's transport classes predate exactOptionalPropertyTypes.
      try: () => client.connect(Function.cast<typeof sdkTransport, Transport>(sdkTransport)),
      catch: (cause) => fail(authFailure(server, cause) ?? "unavailable", cause),
    }).pipe(Effect.tapError(() => closeClient(client)));
    return client;
  });

  const acquire = Effect.fn("ConfiguredMcpClients.acquire")(function* (server: ResolvedMcpServer) {
    // @effect-diagnostics-next-line globalJsonInEffect:off - decoded settings are plain JSON.
    const fingerprint = JSON.stringify(server.transport);
    const existing = entries.get(server.name);
    if (existing?.fingerprint === fingerprint) return existing;
    if (existing !== undefined) yield* drop(server.name, existing);
    const entry: Entry = {
      fingerprint,
      client: yield* Deferred.make<Client, ConfiguredMcpError>(),
      connected: undefined,
      lastUsedAt: yield* Clock.currentTimeMillis,
      active: 0,
    };
    entries.set(server.name, entry);
    // Connecting runs in the service's scope so a caller that gives up does not leave the
    // callers waiting with it on a connection nobody finishes.
    yield* connect(server).pipe(
      Effect.tap((client) => {
        if (entries.get(server.name) !== entry) return closeClient(client);
        entry.connected = client;
        client.onclose = () => {
          if (entries.get(server.name) === entry) entries.delete(server.name);
        };
        return Effect.void;
      }),
      Effect.tapError(() =>
        Effect.sync(() => {
          if (entries.get(server.name) === entry) entries.delete(server.name);
        }),
      ),
      Effect.exit,
      Effect.flatMap((exit) => Deferred.done(entry.client, exit)),
      Effect.forkIn(scope),
    );
    return entry;
  });

  const open: ConfiguredMcpClients["Service"]["open"] = Effect.fn("ConfiguredMcpClients.open")(
    function* (name) {
      const fail = (reason: FailureReason, cause?: unknown) =>
        new ConfiguredMcpError({ server: name, reason, ...(cause === undefined ? {} : { cause }) });
      const configured = (yield* servers).find((server) => server.name === name);
      if (configured === undefined) return yield* fail("not_found");
      if (!configured.enabled) return yield* fail("disabled");
      // `${NAME}` references read T3's own environment, as agent sessions do.
      const [server] = expandEnvironmentReferences(
        [{ name: configured.name, transport: configured.transport }],
        (variable) => environment[variable],
      ).servers;
      if (server === undefined) return yield* fail("needs_sign_in");

      const entry = yield* acquire(server);
      const client = yield* Deferred.await(entry.client);
      entry.lastUsedAt = yield* Clock.currentTimeMillis;

      const request: ConfiguredMcpSession["request"] = (method, params) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            entry.active += 1;
          }),
          () =>
            Effect.tryPromise({
              try: (signal) =>
                client.request({ method, params }, ResultSchema, {
                  signal,
                  timeout: REQUEST_TIMEOUT_MS,
                }),
              catch: (cause) =>
                fail(
                  cause instanceof McpError && cause.code !== ErrorCode.ConnectionClosed
                    ? "upstream_error"
                    : (authFailure(server, cause) ?? "unavailable"),
                  cause,
                ),
            }),
          () =>
            Effect.flatMap(Clock.currentTimeMillis, (now) =>
              Effect.sync(() => {
                entry.active -= 1;
                entry.lastUsedAt = now;
              }),
            ),
        ).pipe(
          Effect.tapError((error) =>
            error.reason === "upstream_error" ? Effect.void : drop(name, entry),
          ),
          Effect.withSpan("ConfiguredMcpClients.request", { attributes: { method } }),
        );

      return {
        capabilities: client.getServerCapabilities() ?? {},
        serverInfo: client.getServerVersion(),
        instructions: client.getInstructions(),
        request,
      };
    },
  );

  const reapIdle = Effect.gen(function* () {
    const now = yield* Clock.currentTimeMillis;
    for (const [name, entry] of entries) {
      if (entry.active === 0 && now - entry.lastUsedAt > IDLE_CLOSE_MS) yield* drop(name, entry);
    }
  });
  yield* reapIdle.pipe(Effect.repeat(Schedule.spaced("1 minute")), Effect.forkIn(scope));
  yield* Scope.addFinalizer(
    scope,
    Effect.forEach(entries, ([name, entry]) => drop(name, entry), { discard: true }),
  );

  return ConfiguredMcpClients.of({ servers, open });
});

export const layer = Layer.effect(ConfiguredMcpClients, make);
