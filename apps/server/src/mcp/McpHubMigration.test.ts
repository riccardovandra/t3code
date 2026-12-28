// @effect-diagnostics nodeBuiltinImport:off
import * as NodeHttp from "node:http";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import type { ResolvedMcpServer } from "@t3tools/contracts/agentTools";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as McpClientOAuth from "./McpClientOAuth.ts";
import * as McpHubMigration from "./McpHubMigration.ts";

const layer = Layer.mergeAll(ServerSettings.layer, McpClientOAuth.layer).pipe(
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
  Layer.provideMerge(
    Layer.fresh(ServerConfig.layerTest(process.cwd(), { prefix: "t3-mcp-hub-migration-test-" })),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, FetchHttpClient.layer)),
);

const hubServer = (
  id: string,
  name: string,
  transport: unknown,
  auth: unknown = { type: "none" },
  enabled = true,
) => ({
  id,
  name,
  enabled,
  transport,
  auth,
  createdAt: "2026-11-01T00:00:00.000Z",
  updatedAt: "2026-11-01T00:00:00.000Z",
});

const setup = Effect.fn("setup")(function* (input: {
  readonly servers: ReadonlyArray<unknown> | string;
  readonly secrets?: Readonly<Record<string, string>>;
  readonly settings?: unknown;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const config = yield* ServerConfig.ServerConfig;
  const secrets = yield* ServerSecretStore.ServerSecretStore;
  const directory = path.dirname(config.settingsPath);
  yield* fs.writeFileString(
    path.join(directory, McpHubMigration.HUB_FILE_NAME),
    typeof input.servers === "string" ? input.servers : JSON.stringify({ servers: input.servers }),
  );
  if (input.settings !== undefined) {
    yield* fs.writeFileString(config.settingsPath, JSON.stringify(input.settings));
  }
  for (const [name, value] of Object.entries(input.secrets ?? {})) {
    yield* secrets.set(name, new TextEncoder().encode(value));
  }
  return {
    markerFile: path.join(directory, McpHubMigration.MARKER_FILE_NAME),
    readSettingsFile: fs.readFileString(config.settingsPath),
  };
});

const SLACK = hubServer("aaaa1111", "slack-bark", {
  type: "stdio",
  command: "/bin/slack",
  args: ["--transport", "stdio"],
  env: { SLACK_MCP_ADD_MESSAGE_TOOL: "true" },
  secretEnv: ["SLACK_TOKEN"],
});
const DOCS = hubServer(
  "bbbb2222",
  "docs-cloud",
  { type: "http", url: "https://docs.example.com/mcp" },
  { type: "header", header: "Authorization" },
);
const FIREFLIES = hubServer(
  "cccc3333",
  "fireflies",
  { type: "http", url: "https://api.fireflies.example/mcp" },
  { type: "oauth" },
);
const GOOGLE_HTTP = hubServer(
  "dddd4444",
  "gmail-http",
  { type: "http", url: "https://gmail.example.com/mcp" },
  { type: "oauth", client: { clientId: "client-1", redirectUri: "x", hasClientSecret: true } },
  false,
);
const PLAIN = hubServer("eeee5555", "plain", { type: "http", url: "https://plain.example/mcp" });

const HUB_SECRETS = {
  "mcp-server-aaaa1111-env-SLACK_TOKEN": "xoxp-secret-slack",
  "mcp-server-bbbb2222-header": "Bearer docs-secret-token",
  "mcp-server-dddd4444-oauth-client-secret": "google-client-secret",
};

it.effect("moves each transport and auth kind, with secrets only in the store", () =>
  Effect.gen(function* () {
    const { markerFile, readSettingsFile } = yield* setup({
      servers: [SLACK, DOCS, FIREFLIES, GOOGLE_HTTP, PLAIN],
      secrets: HUB_SECRETS,
    });
    const marker = yield* McpHubMigration.migrateHubServers();
    assert.deepStrictEqual(marker?.added, [
      "slack-bark",
      "docs-cloud",
      "fireflies",
      "gmail-http",
      "plain",
    ]);
    assert.deepStrictEqual(marker?.grants, { fireflies: "pending", "gmail-http": "pending" });

    const { mcpServers } = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
    assert.deepStrictEqual(mcpServers["slack-bark"], {
      enabled: true,
      transport: {
        type: "stdio",
        command: "/bin/slack",
        args: ["--transport", "stdio"],
        env: [
          { name: "SLACK_MCP_ADD_MESSAGE_TOOL", value: "true", sensitive: false },
          { name: "SLACK_TOKEN", value: "xoxp-secret-slack", sensitive: true, valueRedacted: true },
        ],
      },
    });
    assert.deepStrictEqual(mcpServers["docs-cloud"]?.transport, {
      type: "http",
      url: "https://docs.example.com/mcp",
      headers: [
        {
          name: "Authorization",
          value: "Bearer docs-secret-token",
          sensitive: true,
          valueRedacted: true,
        },
      ],
    });
    assert.deepStrictEqual(mcpServers.fireflies?.transport, {
      type: "http",
      url: "https://api.fireflies.example/mcp",
      headers: [],
    });
    assert.strictEqual(mcpServers["gmail-http"]?.enabled, false);
    const gmail = mcpServers["gmail-http"]?.transport;
    assert.strictEqual(gmail?.type === "http" ? gmail.oauth?.clientId : undefined, "client-1");
    assert.strictEqual(
      gmail?.type === "http" ? gmail.oauth?.clientSecret?.value : undefined,
      "google-client-secret",
    );
    assert.deepStrictEqual(mcpServers.plain?.transport, {
      type: "http",
      url: "https://plain.example/mcp",
      headers: [],
    });

    const file = yield* readSettingsFile;
    for (const value of Object.values(HUB_SECRETS)) assert.notInclude(file, value);
    assert.match(file, /"valueRedacted":\s*true/);
    const fs = yield* FileSystem.FileSystem;
    assert.isTrue(yield* fs.exists(markerFile));
  }).pipe(Effect.provide(layer)),
);

it.effect("runs once, skips names settings already has, and never re-adds a removed server", () =>
  Effect.gen(function* () {
    yield* setup({
      servers: [SLACK, DOCS],
      secrets: HUB_SECRETS,
      settings: {
        mcpServers: {
          "docs-cloud": { transport: { type: "http", url: "https://mine.example/mcp" } },
        },
      },
    });
    const settings = yield* ServerSettings.ServerSettingsService;
    const marker = yield* McpHubMigration.migrateHubServers();
    assert.deepStrictEqual(marker?.added, ["slack-bark"]);
    assert.deepStrictEqual(marker?.skipped, [
      { name: "docs-cloud", reason: "settings.json already has this name" },
    ]);
    const kept = (yield* settings.getSettings).mcpServers["docs-cloud"]?.transport;
    assert.strictEqual(kept?.type === "http" ? kept.url : undefined, "https://mine.example/mcp");

    yield* settings.updateSettings({ mcpServers: { "slack-bark": null } });
    const again = yield* McpHubMigration.migrateHubServers();
    assert.deepStrictEqual(again, marker);
    assert.isUndefined((yield* settings.getSettings).mcpServers["slack-bark"]);
  }).pipe(Effect.provide(layer)),
);

it.effect("leaves settings alone for an unreadable file and skips unreadable entries", () =>
  Effect.gen(function* () {
    const { markerFile } = yield* setup({ servers: "{ not json" });
    const fs = yield* FileSystem.FileSystem;
    const failed = yield* Effect.exit(McpHubMigration.migrateHubServers());
    assert.isTrue(failed._tag === "Failure");
    assert.isFalse(yield* fs.exists(markerFile));
    const settings = yield* ServerSettings.ServerSettingsService;
    assert.deepStrictEqual((yield* settings.getSettings).mcpServers, {});

    yield* setup({
      servers: [
        { name: "broken", transport: { type: "carrier-pigeon" } },
        hubServer("ffff6666", "Bad Name", { type: "http", url: "https://x.example/mcp" }),
        PLAIN,
      ],
    });
    const marker = yield* McpHubMigration.migrateHubServers();
    assert.deepStrictEqual(marker?.added, ["plain"]);
    assert.deepStrictEqual(
      marker?.skipped.map((entry) => entry.name),
      ["broken", "Bad Name"],
    );
  }).pipe(Effect.provide(layer)),
);

it.effect("does nothing without a hub file", () =>
  Effect.gen(function* () {
    assert.isUndefined(yield* McpHubMigration.migrateHubServers());
  }).pipe(Effect.provide(layer)),
);

/** An OAuth MCP server whose token endpoint refreshes `refresh-1` into `access-2`. */
const oauthServer = Effect.acquireRelease(
  Effect.promise(
    () =>
      new Promise<{
        readonly url: string;
        readonly refreshes: Array<Record<string, string>>;
        readonly close: () => void;
      }>((resolve) => {
        const refreshes: Array<Record<string, string>> = [];
        const server = NodeHttp.createServer((request, response) => {
          let body = "";
          request.on("data", (chunk) => (body += chunk));
          request.on("end", () => {
            const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
            const json = (status: number, value: unknown) => {
              response.writeHead(status, { "content-type": "application/json" });
              response.end(JSON.stringify(value));
            };
            const path = (request.url ?? "").split("?")[0] ?? "";
            if (path.startsWith("/.well-known/oauth-protected-resource")) {
              return json(200, { resource: `${base}/mcp`, authorization_servers: [base] });
            }
            if (path === "/.well-known/oauth-authorization-server") {
              return json(200, {
                issuer: base,
                authorization_endpoint: `${base}/authorize`,
                token_endpoint: `${base}/token`,
                registration_endpoint: `${base}/register`,
                response_types_supported: ["code"],
                token_endpoint_auth_methods_supported: ["none"],
              });
            }
            if (path === "/token") {
              refreshes.push(Object.fromEntries(new URLSearchParams(body)));
              return json(200, { access_token: "access-2", expires_in: 3600 });
            }
            return json(404, {});
          });
        });
        server.listen(0, "127.0.0.1", () => {
          const base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
          resolve({ url: `${base}/mcp`, refreshes, close: () => server.close() });
        });
      }),
  ),
  (server) => Effect.sync(server.close),
);

it.effect("carries a hub sign-in that McpClientOAuth then uses and refreshes", () =>
  Effect.gen(function* () {
    const mock = yield* oauthServer;
    const hub = hubServer(
      "abcd1234",
      "fireflies",
      { type: "http", url: mock.url },
      { type: "oauth" },
    );
    yield* setup({
      servers: [hub],
      secrets: {
        "mcp-server-abcd1234-oauth-tokens": JSON.stringify({
          tokens: { access_token: "access-1", refresh_token: "refresh-1", token_type: "Bearer" },
          redirectUri: "http://127.0.0.1:3773/oauth/mcp-client/callback",
          // Expired (the test clock starts at 0), so the first use refreshes at the discovered endpoint.
          expiresAt: 1,
        }),
        "mcp-server-abcd1234-oauth-registration": JSON.stringify({
          client_id: "hub-client",
          redirect_uris: ["http://127.0.0.1:3773/oauth/mcp-client/callback"],
        }),
      },
    });
    const marker = yield* McpHubMigration.migrateHubServers();
    assert.deepStrictEqual(marker?.grants, { fireflies: "pending" });
    const carried = yield* McpHubMigration.carryPendingGrants(marker!);
    assert.deepStrictEqual(carried.grants, { fireflies: "carried" });

    const oauth = yield* McpClientOAuth.McpClientOAuth;
    const settings = yield* (yield* ServerSettings.ServerSettingsService).getSettings;
    const server: ResolvedMcpServer = {
      name: "fireflies",
      transport: settings.mcpServers.fireflies!.transport,
    };
    assert.isTrue(yield* oauth.holdsToken(server));
    assert.strictEqual(yield* oauth.accessToken(server), "access-2");
    assert.deepStrictEqual(mock.refreshes, [
      {
        grant_type: "refresh_token",
        refresh_token: "refresh-1",
        resource: mock.url,
        client_id: "hub-client",
      },
    ]);
    // Carrying again keeps the newer grant McpClientOAuth now holds.
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const key = yield* McpHubMigration.clientOAuthSecretName("fireflies", mock.url);
    const before = yield* secrets.get(key);
    assert.strictEqual(yield* McpHubMigration.carryGrant(hub as never), "carried");
    assert.deepStrictEqual(yield* secrets.get(key), before);
  }).pipe(Effect.scoped, Effect.provide(layer)),
);

it.effect("keeps a sign-in pending while its server cannot be reached", () =>
  Effect.gen(function* () {
    const url = "http://127.0.0.1:9/mcp";
    yield* setup({
      servers: [hubServer("abcd5678", "upwork", { type: "http", url }, { type: "oauth" })],
      secrets: {
        "mcp-server-abcd5678-oauth-tokens": JSON.stringify({
          tokens: { access_token: "a", refresh_token: "r" },
          redirectUri: "http://127.0.0.1:3773/oauth/mcp-client/callback",
        }),
        "mcp-server-abcd5678-oauth-registration": JSON.stringify({ client_id: "c" }),
      },
    });
    const marker = yield* McpHubMigration.migrateHubServers();
    const next = yield* McpHubMigration.carryPendingGrants(marker!);
    assert.deepStrictEqual(next.grants, { upwork: "pending" });
    const secrets = yield* ServerSecretStore.ServerSecretStore;
    const key = yield* McpHubMigration.clientOAuthSecretName("upwork", url);
    assert.isTrue(Option.isNone(yield* secrets.get(key)));
  }).pipe(Effect.provide(layer)),
);
