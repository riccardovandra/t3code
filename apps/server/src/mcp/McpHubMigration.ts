/**
 * Fork: moves the retired MCP hub's servers into settings.json once. The hub file and secrets stay
 * as a backup an older build can read; a marker file stops a second run. Copying an OAuth grant
 * needs a network discovery, so it runs in the background and retries on later starts.
 */
import { discoverOAuthServerInfo } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  McpServerName,
  type McpServerConfig,
  type McpServerVariable,
} from "@t3tools/contracts/agentTools";
import type { ServerSettings as ServerSettingsValue } from "@t3tools/contracts/settings";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import { parseCredentialDestination } from "./mcpUpstreamDestination.ts";

export const HUB_FILE_NAME = "mcp-servers.json";
export const MARKER_FILE_NAME = "mcp-servers.migrated.json";

// The hub's own format, frozen here now that its contracts are gone.
const HubTransport = Schema.Union([
  Schema.Struct({ type: Schema.Literal("http"), url: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("stdio"),
    command: Schema.String,
    args: Schema.Array(Schema.String),
    env: Schema.Record(Schema.String, Schema.String),
    secretEnv: Schema.Array(Schema.String),
  }),
]);
const HubAuth = Schema.Union([
  Schema.Struct({ type: Schema.Literal("none") }),
  Schema.Struct({ type: Schema.Literal("header"), header: Schema.String }),
  Schema.Struct({
    type: Schema.Literal("oauth"),
    client: Schema.optional(
      Schema.Struct({ clientId: Schema.String, hasClientSecret: Schema.Boolean }),
    ),
  }),
]);
const HubServer = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  enabled: Schema.Boolean,
  transport: HubTransport,
  auth: HubAuth,
});
type HubServer = typeof HubServer.Type;
const decodeHubFile = Schema.decodeUnknownEffect(
  Schema.fromJsonString(Schema.Struct({ servers: Schema.Array(Schema.Unknown) })),
);
const decodeHubServer = Schema.decodeUnknownOption(HubServer);
const isServerName = Schema.is(McpServerName);

const hubSecretNames = (id: string) => ({
  header: `mcp-server-${id}-header`,
  env: (key: string) => `mcp-server-${id}-env-${key}`,
  oauthTokens: `mcp-server-${id}-oauth-tokens`,
  oauthRegistration: `mcp-server-${id}-oauth-registration`,
  oauthClientSecret: `mcp-server-${id}-oauth-client-secret`,
});

const GrantState = Schema.Literals(["pending", "carried", "not-carried"]);
type GrantState = typeof GrantState.Type;
const Marker = Schema.Struct({
  version: Schema.Literal(1),
  migratedAt: Schema.String,
  added: Schema.Array(Schema.String),
  skipped: Schema.Array(Schema.Struct({ name: Schema.String, reason: Schema.String })),
  /** OAuth servers whose hub sign-in is copied, by name. */
  grants: Schema.Record(Schema.String, GrantState),
});
export type McpHubMigrationMarker = typeof Marker.Type;
const MarkerJson = Schema.fromJsonString(Marker);
const decodeMarker = Schema.decodeUnknownEffect(MarkerJson);
const encodeMarker = Schema.encodeEffect(MarkerJson);

const isOAuthHttp = (server: HubServer) =>
  server.auth.type === "oauth" && server.transport.type === "http";

const paths = Effect.gen(function* () {
  const path = yield* Path.Path;
  const { settingsPath } = yield* ServerConfig.ServerConfig;
  const directory = path.dirname(settingsPath);
  return {
    hubFile: path.join(directory, HUB_FILE_NAME),
    markerFile: path.join(directory, MARKER_FILE_NAME),
  };
});

const readMarker = Effect.fn("McpHubMigration.readMarker")(function* (markerFile: string) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(markerFile))) return undefined;
  return yield* fs.readFileString(markerFile).pipe(Effect.flatMap(decodeMarker));
});

const writeMarker = Effect.fn("McpHubMigration.writeMarker")(function* (
  markerFile: string,
  marker: McpHubMigrationMarker,
) {
  const contents = yield* encodeMarker(marker);
  yield* writeFileStringAtomically({ filePath: markerFile, contents: `${contents}\n` });
});

/** The hub's servers that decode; the others are skipped by name where one can be read. */
const readHubServers = Effect.fn("McpHubMigration.readHubServers")(function* (hubFile: string) {
  const fs = yield* FileSystem.FileSystem;
  const { servers } = yield* fs.readFileString(hubFile).pipe(Effect.flatMap(decodeHubFile));
  const valid: Array<HubServer> = [];
  const skipped: Array<{ name: string; reason: string }> = [];
  for (const raw of servers) {
    const decoded = decodeHubServer(raw);
    if (Option.isSome(decoded)) {
      valid.push(decoded.value);
      continue;
    }
    const name =
      typeof raw === "object" && raw !== null && "name" in raw && typeof raw.name === "string"
        ? raw.name
        : "(unnamed)";
    skipped.push({ name, reason: "unreadable entry" });
  }
  return { servers: valid, skipped };
});

const readSecretText = (secrets: ServerSecretStore.ServerSecretStore["Service"], name: string) =>
  secrets
    .get(name)
    .pipe(
      Effect.map(Option.map((bytes) => new TextDecoder().decode(bytes))),
      Effect.map(Option.getOrUndefined),
    );

/**
 * The hub server as a settings.json entry, its secrets inline: the settings service moves every
 * sensitive value to the secret store before anything reaches the file. A secret the store no
 * longer holds stays an empty sensitive value, shown in Settings → Tools for the user to fill.
 */
const toSettingsServer = Effect.fn("McpHubMigration.toSettingsServer")(function* (
  server: HubServer,
) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const names = hubSecretNames(server.id);
  const secret = (name: string) =>
    readSecretText(secrets, name).pipe(Effect.map((value) => value ?? ""));
  const sensitive = (name: string, value: string): McpServerVariable => ({
    name,
    value,
    sensitive: true,
  });

  if (server.transport.type === "stdio") {
    const env: Array<McpServerVariable> = Object.entries(server.transport.env).map(
      ([name, value]) => ({ name, value, sensitive: false }),
    );
    for (const key of server.transport.secretEnv) {
      env.push(sensitive(key, yield* secret(names.env(key))));
    }
    return {
      enabled: server.enabled,
      transport: {
        type: "stdio",
        command: server.transport.command,
        args: [...server.transport.args],
        env,
      },
    } satisfies McpServerConfig;
  }

  const headers =
    server.auth.type === "header"
      ? [sensitive(server.auth.header, yield* secret(names.header))]
      : [];
  const client = server.auth.type === "oauth" ? server.auth.client : undefined;
  const clientSecret =
    client?.hasClientSecret === true ? yield* secret(names.oauthClientSecret) : "";
  return {
    enabled: server.enabled,
    transport: {
      type: "http",
      url: server.transport.url,
      headers,
      ...(client === undefined
        ? {}
        : {
            oauth: {
              clientId: client.clientId,
              ...(clientSecret === ""
                ? {}
                : { clientSecret: { value: clientSecret, sensitive: true } }),
            },
          }),
    },
  } satisfies McpServerConfig;
});

/**
 * Copies the hub servers into settings.json once, keeping names (agents call their tools by
 * them) and switches, and skipping a name settings already has. Returns the marker, or undefined
 * when there is nothing to move. A failure changes nothing and is retried on the next start.
 */
export const migrateHubServers = Effect.fn("McpHubMigration.migrateHubServers")(function* () {
  const fs = yield* FileSystem.FileSystem;
  const settings = yield* ServerSettings.ServerSettingsService;
  const { hubFile, markerFile } = yield* paths;
  const existing = yield* readMarker(markerFile);
  if (existing !== undefined) return existing;
  if (!(yield* fs.exists(hubFile))) return undefined;

  const hub = yield* readHubServers(hubFile);
  const candidates: Array<{ readonly server: HubServer; readonly config: McpServerConfig }> = [];
  const skipped = [...hub.skipped];
  for (const server of hub.servers) {
    if (!isServerName(server.name)) {
      skipped.push({ name: server.name, reason: "name settings.json does not accept" });
      continue;
    }
    candidates.push({ server, config: yield* toSettingsServer(server) });
  }

  let added: ReadonlyArray<HubServer> = [];
  yield* settings.updateSettingsWith((current: ServerSettingsValue) => {
    const fresh = candidates.filter(
      ({ server }) => !Object.hasOwn(current.mcpServers, server.name),
    );
    added = fresh.map(({ server }) => server);
    return {
      mcpServers: Object.fromEntries(fresh.map(({ server, config }) => [server.name, config])),
    };
  });
  const addedNames = new Set(added.map((server) => server.name));
  for (const { server } of candidates) {
    if (!addedNames.has(server.name)) {
      skipped.push({ name: server.name, reason: "settings.json already has this name" });
    }
  }

  const marker: McpHubMigrationMarker = {
    version: 1,
    migratedAt: DateTime.formatIso(yield* DateTime.now),
    added: [...addedNames],
    skipped,
    grants: Object.fromEntries(
      added.filter(isOAuthHttp).map((server) => [server.name, "pending" as const]),
    ),
  };
  yield* writeMarker(markerFile, marker);
  yield* Effect.logInfo("Moved MCP hub servers into settings.json", {
    added: marker.added,
    skipped: marker.skipped,
  });
  return marker;
});

/** `McpClientOAuth`'s store key for a server: a digest of its name and URL. */
export const clientOAuthSecretName = Effect.fn("McpHubMigration.clientOAuthSecretName")(function* (
  name: string,
  url: string,
) {
  const digest = yield* Digest.Digest;
  const hex = yield* digest.digestHex(
    Digest.sha256,
    new TextEncoder().encode(`${name}\u0000${url}`),
  );
  return `mcp-client-oauth-${hex.slice(0, 32)}`;
});

const HubSession = Schema.fromJsonString(
  Schema.Struct({
    tokens: Schema.Struct({
      access_token: Schema.String,
      refresh_token: Schema.optional(Schema.String),
    }),
    expiresAt: Schema.optional(Schema.Number),
  }),
);
const HubRegistration = Schema.fromJsonString(
  Schema.Struct({ client_id: Schema.String, client_secret: Schema.optional(Schema.String) }),
);
const decodeHubSession = Schema.decodeUnknownOption(HubSession);
const decodeHubRegistration = Schema.decodeUnknownOption(HubRegistration);

/** `McpClientOAuth`'s grant format; its round trip through that service is tested. */
const ClientOAuthGrant = Schema.fromJsonString(
  Schema.Struct({
    accessToken: Schema.String,
    refreshToken: Schema.optional(Schema.String),
    expiresAt: Schema.optional(Schema.Number),
    tokenEndpoint: Schema.String,
    clientId: Schema.String,
    issuedClientSecret: Schema.optional(Schema.String),
    configuredClient: Schema.optional(Schema.Boolean),
    issuer: Schema.String,
    basicAuth: Schema.optional(Schema.Boolean),
    resource: Schema.String,
    url: Schema.String,
  }),
);
const encodeGrant = Schema.encodeEffect(ClientOAuthGrant);

class DiscoveryUnavailable extends Schema.TaggedError<DiscoveryUnavailable>()(
  "DiscoveryUnavailable",
  { cause: Schema.Defect() },
) {}

/** Where the hub's sign-in was issued: the same discovery the hub's SDK flow ran. */
const discoverTokenEndpoint = Effect.fn("McpHubMigration.discoverTokenEndpoint")(function* (
  url: string,
) {
  // The SDK reads a failed fetch as "no metadata"; one that never got an answer must be retried.
  let unreachable = false;
  // A redirect is never followed, and it settles the carry: the SDK would otherwise fall back to
  // another issuer. It reads as a 404 so the SDK neither throws nor keeps the grant pending.
  let redirected = false;
  const fetchFn: typeof fetch = async (input, init) => {
    if (redirected) return new Response(null, { status: 404 });
    // @effect-diagnostics-next-line globalFetch:off - the MCP SDK's discovery takes a fetch function.
    const response = await fetch(input, { ...init, redirect: "manual" }).catch((cause: unknown) => {
      unreachable = true;
      throw cause;
    });
    if (response.status < 300 || response.status >= 400) return response;
    redirected = true;
    await response.body?.cancel().catch(() => undefined);
    return new Response(null, { status: 404 });
  };
  const info = yield* Effect.tryPromise({
    try: () => discoverOAuthServerInfo(url, { fetchFn }),
    catch: (cause) => new DiscoveryUnavailable({ cause }),
  }).pipe(
    Effect.timeoutOrElse({
      duration: "15 seconds",
      orElse: () => Effect.fail(new DiscoveryUnavailable({ cause: "timeout" })),
    }),
  );
  if (redirected) return undefined;
  const metadata = info.authorizationServerMetadata;
  if (metadata === undefined && unreachable) {
    return yield* new DiscoveryUnavailable({ cause: "unreachable" });
  }
  const issuer = parseCredentialDestination(info.authorizationServerUrl);
  // As McpClientOAuth reads RFC 8414 §3.3: the metadata must name the issuer it was fetched for.
  const named = metadata?.issuer.replace(/\/$/, "");
  if (named !== undefined && named !== info.authorizationServerUrl.replace(/\/$/, "")) {
    return undefined;
  }
  const tokenEndpoint =
    metadata === undefined ? undefined : parseCredentialDestination(metadata.token_endpoint);
  if (issuer === undefined || tokenEndpoint === undefined) return undefined;
  const methods = metadata?.token_endpoint_auth_methods_supported;
  return {
    issuer: issuer.toString(),
    tokenEndpoint: tokenEndpoint.toString(),
    // As McpClientOAuth reads RFC 8414 §2: without the list, the server takes Basic.
    basicAuthOnly:
      methods === undefined ||
      (methods.includes("client_secret_basic") && !methods.includes("client_secret_post")),
  };
});

/**
 * Copies one server's hub sign-in into `McpClientOAuth`'s store. "pending" when discovery could
 * not reach the server, to try again later; "not-carried" when there is nothing usable to copy.
 */
export const carryGrant = Effect.fn("McpHubMigration.carryGrant")(function* (server: HubServer) {
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const settings = yield* ServerSettings.ServerSettingsService;
  if (server.transport.type !== "http" || server.auth.type !== "oauth") {
    return "not-carried" as const;
  }
  const url = server.transport.url;
  if (parseCredentialDestination(url) === undefined) return "not-carried" as const;
  // The user may have changed the server since; a grant only fits the address it was issued for.
  const configured = (yield* settings.getSettings).mcpServers[server.name];
  if (configured?.transport.type !== "http" || configured.transport.url !== url) {
    return "not-carried" as const;
  }
  const key = yield* clientOAuthSecretName(server.name, url);
  // Signed in again through T3 meanwhile: that grant is newer.
  if (Option.isSome(yield* secrets.get(key))) return "carried" as const;

  const names = hubSecretNames(server.id);
  const session = Option.getOrUndefined(
    decodeHubSession((yield* readSecretText(secrets, names.oauthTokens)) ?? ""),
  );
  if (session === undefined) return "not-carried" as const;
  const now = yield* Clock.currentTimeMillis;
  if (
    session.tokens.refresh_token === undefined &&
    session.expiresAt !== undefined &&
    session.expiresAt <= now
  ) {
    return "not-carried" as const;
  }

  const client = server.auth.client;
  let clientId: string;
  let issuedClientSecret: string | undefined;
  if (client !== undefined) {
    if (configured.transport.oauth?.clientId !== client.clientId) return "not-carried" as const;
    clientId = client.clientId;
  } else {
    const registration = Option.getOrUndefined(
      decodeHubRegistration((yield* readSecretText(secrets, names.oauthRegistration)) ?? ""),
    );
    if (registration === undefined) return "not-carried" as const;
    clientId = registration.client_id;
    issuedClientSecret = registration.client_secret;
  }

  const discovered = yield* discoverTokenEndpoint(url).pipe(
    Effect.catchTags({ DiscoveryUnavailable: () => Effect.succeed(null) }),
  );
  if (discovered === null) return "pending" as const;
  if (discovered === undefined) return "not-carried" as const;

  const candidate = {
    accessToken: session.tokens.access_token,
    ...(session.tokens.refresh_token === undefined
      ? {}
      : { refreshToken: session.tokens.refresh_token }),
    ...(session.expiresAt === undefined ? {} : { expiresAt: session.expiresAt }),
    tokenEndpoint: discovered.tokenEndpoint,
    clientId,
    ...(issuedClientSecret === undefined ? {} : { issuedClientSecret }),
    ...(client === undefined ? {} : { configuredClient: true }),
    issuer: discovered.issuer,
    ...(discovered.basicAuthOnly ? { basicAuth: true } : {}),
    resource: url,
    url,
  };
  // Discovery took a while: the server may have changed, or the user signed in through T3.
  const current = (yield* settings.getSettings).mcpServers[server.name];
  if (current?.transport.type !== "http" || current.transport.url !== url) {
    return "not-carried" as const;
  }
  // A grant McpClientOAuth would refuse to use is no sign-in at all.
  if (
    !McpClientOAuth.grantMatches({ name: server.name, transport: current.transport }, candidate)
  ) {
    return "not-carried" as const;
  }
  const grant = yield* encodeGrant(candidate);
  // Create, not set: a sign-in through T3 during discovery is newer and wins.
  return yield* secrets.create(key, new TextEncoder().encode(grant)).pipe(
    Effect.as("carried" as const),
    Effect.catchIf(ServerSecretStore.isSecretAlreadyExistsError, () =>
      Effect.succeed("carried" as const),
    ),
  );
});

/** Settles every pending grant it can; returns the marker as it now stands. */
export const carryPendingGrants = Effect.fn("McpHubMigration.carryPendingGrants")(function* (
  marker: McpHubMigrationMarker,
) {
  const { hubFile, markerFile } = yield* paths;
  // Retries pass the first marker; earlier attempts may have settled some grants since.
  const latest = (yield* readMarker(markerFile)) ?? marker;
  const pending = Object.entries(latest.grants).filter(([, state]) => state === "pending");
  if (pending.length === 0) return latest;
  const { servers } = yield* readHubServers(hubFile);
  const grants = { ...latest.grants };
  for (const [name] of pending) {
    const server = servers.find((candidate) => candidate.name === name);
    grants[name] =
      server === undefined
        ? "not-carried"
        : yield* carryGrant(server).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("Could not copy an MCP hub sign-in", { server: name, cause }).pipe(
                Effect.as("pending" as const),
              ),
            ),
          );
  }
  const next = { ...latest, grants };
  yield* writeMarker(markerFile, next);
  yield* Effect.logInfo("MCP hub sign-ins", { grants });
  return next;
});

const stillPending = (marker: McpHubMigrationMarker) =>
  Object.values(marker.grants).includes("pending");

/**
 * Runs at server start, before provider sessions read settings. Never fails the start: a failed
 * move logs and runs again next time. Sign-ins are copied in the background, a few tries apart.
 */
export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const marker = yield* migrateHubServers().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("Could not move MCP hub servers into settings.json", cause).pipe(
          Effect.as(undefined),
        ),
      ),
    );
    if (marker === undefined || !stillPending(marker)) return;
    const scope = yield* Effect.scope;
    yield* carryPendingGrants(marker).pipe(
      Effect.filterOrFail(
        (next) => !stillPending(next),
        () => "still pending" as const,
      ),
      Effect.retry({ schedule: Schedule.spaced("1 minute"), times: 4 }),
      Effect.catchCause((cause) =>
        Effect.logWarning("Some MCP hub sign-ins were not copied yet", cause),
      ),
      Effect.forkIn(scope),
    );
  }),
);
