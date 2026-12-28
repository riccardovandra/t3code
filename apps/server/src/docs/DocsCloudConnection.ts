/** Whether settings.json connects this environment's agents to Docs Cloud. */
import type { ServerSettings } from "@t3tools/contracts/settings";
import { DOCS_CLOUD_MCP_SERVER_NAME } from "@t3tools/provider-core/server/orchestrationInstructions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Stream from "effect/Stream";

import * as ServerSettingsService from "../serverSettings.ts";

/** Matches the servers provider sessions get: an enabled server, by name. */
const docsCloudConnected = (settings: ServerSettings): boolean =>
  settings.mcpServers[DOCS_CLOUD_MCP_SERVER_NAME]?.enabled === true;

export class DocsCloudConnection extends Context.Service<
  DocsCloudConnection,
  {
    /** Emits the new value each time the connection is set up or removed. */
    readonly changes: Stream.Stream<boolean>;
  }
>()("t3/docs/DocsCloudConnection") {}

const make = Effect.gen(function* () {
  const settings = yield* ServerSettingsService.ServerSettingsService;
  // Subscribed before the first read, so a change between the two is not lost.
  const updates = yield* settings.subscribeChanges;
  let connected = yield* settings.getSettings.pipe(
    Effect.map(docsCloudConnected),
    Effect.catch((cause) =>
      Effect.logWarning("Could not read settings for Docs Cloud.", { cause }).pipe(
        Effect.as(false),
      ),
    ),
  );
  const changed = yield* PubSub.unbounded<boolean>();
  yield* updates.pipe(
    Stream.map(docsCloudConnected),
    Stream.runForEach((next) => {
      if (next === connected) return Effect.void;
      connected = next;
      return PubSub.publish(changed, next);
    }),
    Effect.forkScoped,
  );
  return DocsCloudConnection.of({ changes: Stream.fromPubSub(changed) });
});

export const layer = Layer.effect(DocsCloudConnection, make);
