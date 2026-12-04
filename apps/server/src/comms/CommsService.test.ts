// @effect-diagnostics-next-line nodeBuiltinImport:off - reads CSV fixtures synchronously at module load.
import * as NodeFS from "node:fs";

import { assert, describe, it } from "@effect/vitest";
import type { McpServerEntry, McpServerId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as McpServerRegistry from "../mcpHub/McpServerRegistry.ts";
import * as McpUpstreamClients from "../mcpHub/McpUpstreamClients.ts";
import * as CommsService from "./CommsService.ts";
import { SLACK_SEND_DISABLED } from "./slackSource.ts";

const fixture = (name: string) =>
  NodeFS.readFileSync(new URL(`./fixtures/${name}.csv`, import.meta.url), "utf8");

const stdio = (id: string, name: string, args: Array<string>, enabled = true) =>
  ({
    id,
    name,
    enabled,
    transport: {
      type: "stdio",
      command: "/home/me/.local/share/ai-tools/run.sh",
      args,
      env: {},
      secretEnv: [],
    },
    auth: { type: "none" },
  }) as unknown as McpServerEntry;

const SLACK_ARGS = [
  "slack-work",
  "--",
  "/opt/slack-mcp-server/1.3.0/slack-mcp-server",
  "--transport",
  "stdio",
];
const slackWork = stdio("slack-work", "slack-work", SLACK_ARGS);

const SLACK_TOOLS = [
  "channels_list",
  "conversations_unreads",
  "conversations_history",
  "conversations_replies",
  "conversations_mark",
];

const TOOL_OUTPUT: Record<string, string | ((args: Record<string, unknown>) => string)> = {
  channels_list: (args) =>
    fixture(args["channel_types"] === "im,mpim" ? "channels_list_direct" : "channels_list"),
  users_search: fixture("users_search"),
  conversations_unreads: fixture("conversations_unreads"),
  conversations_history: fixture("conversations_history"),
  conversations_replies: fixture("conversations_replies"),
  conversations_mark: "Marked as read",
  conversations_add_message:
    "MsgID,UserID,UserName,RealName,Channel,ThreadTs,Text,Time,Permalink,Cursor\n1796380000.000100,U1,me,Me,C0700000002,,hi,2026-12-04T10:00:00Z,,\n",
};

/** A Slack MCP session that records tool calls. */
const makeHub = (
  options: {
    tools?: Array<string>;
    openError?: McpUpstreamClients.McpUpstreamError["reason"];
    toolError?: string;
  } = {},
) => {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const opened: Array<McpServerId> = [];
  const service = McpUpstreamClients.McpUpstreamClients.of({
    open: (id) =>
      options.openError
        ? Effect.fail(
            new McpUpstreamClients.McpUpstreamError({ serverId: id, reason: options.openError }),
          )
        : Effect.sync(() => {
            opened.push(id);
            return {
              capabilities: { tools: {} },
              serverInfo: undefined,
              instructions: undefined,
              request: (method, params) =>
                Effect.sync(() => {
                  if (method === "tools/list") {
                    return { tools: (options.tools ?? SLACK_TOOLS).map((name) => ({ name })) };
                  }
                  const call = params as { name: string; arguments: Record<string, unknown> };
                  calls.push(call);
                  if (options.toolError) {
                    return { isError: true, content: [{ type: "text", text: options.toolError }] };
                  }
                  const output = TOOL_OUTPUT[call.name] ?? "";
                  const text = typeof output === "function" ? output(call.arguments) : output;
                  return { content: [{ type: "text", text }] };
                }),
            };
          }),
  });
  return { calls, opened, layer: Layer.succeed(McpUpstreamClients.McpUpstreamClients, service) };
};

const makeLayer = (servers: Array<McpServerEntry>, hub: ReturnType<typeof makeHub>) =>
  CommsService.layer.pipe(
    Layer.provide(hub.layer),
    Layer.provide(
      Layer.mock(McpServerRegistry.McpServerRegistry)({
        list: Effect.succeed({ servers }),
      }),
    ),
  );

const comms = CommsService.CommsService;

describe("CommsService", () => {
  it("lists enabled slack-mcp-server hub servers as sources", () => {
    const sources = CommsService.commsSourcesFrom([
      slackWork,
      stdio("slack-off", "slack-off", SLACK_ARGS, false),
      stdio("google", "google", ["google", "--", "uvx", "workspace-mcp", "--tools", "gmail"]),
      stdio("not-slack", "not-slack", ["slack-mcp-server-wrapper.sh"]),
      {
        ...slackWork,
        id: "http-slack",
        transport: { type: "http", url: "https://mcp.slack.com/mcp" },
      } as unknown as McpServerEntry,
    ]);
    assert.deepStrictEqual(sources, [{ id: "slack-work", name: "slack-work", kind: "slack" }]);
  });

  it.effect("lists channels and DMs apart, then unread conversations on their own", () => {
    const hub = makeHub();
    return Effect.gen(function* () {
      const service = yield* comms;
      const list = yield* service.conversations({ sourceId: slackWork.id });
      assert.isFalse(list.unreadKnown);
      assert.deepStrictEqual(
        list.conversations.map((c) => [c.id, c.name, c.kind]),
        [
          ["C0700000002", "#client-acme", "channel"],
          ["C0700000004", "#announcements", "channel"],
          ["D0700000003", "Sam Rivera", "dm"],
          ["C0700000005", "CRM rollout", "group"],
          ["C0700000006", "Alex Kim, Sam Rivera", "group"],
          ["C0700000007", "Jo Park", "group"],
        ],
      );
      assert.deepStrictEqual(
        hub.calls.map((call) => call.arguments["channel_types"]),
        ["public_channel,private_channel", "im,mpim"],
      );
      const unread = yield* service.conversations({ sourceId: slackWork.id, unread: true });
      assert.isTrue(unread.unreadKnown);
      assert.deepStrictEqual(
        unread.conversations.map((c) => [c.id, c.unreadCount]),
        [
          ["C0700000002", 3],
          ["D0700000009", 1],
        ],
      );
      assert.deepStrictEqual(hub.opened, ["slack-work", "slack-work"]);
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("answers no unread counts when the unread scan fails", () => {
    const hub = makeHub({ toolError: "timeout" });
    return Effect.gen(function* () {
      const unread = yield* (yield* comms).conversations({ sourceId: slackWork.id, unread: true });
      assert.deepStrictEqual(unread, { conversations: [], unreadKnown: false });
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("searches channels and DMs by name", () => {
    const hub = makeHub();
    return Effect.gen(function* () {
      const result = yield* (yield* comms).conversations({
        sourceId: slackWork.id,
        query: "acme",
      });
      assert.isFalse(result.unreadKnown);
      assert.deepStrictEqual(hub.calls, [
        {
          name: "channels_list",
          arguments: { channel_types: "public_channel,private_channel", limit: 999, query: "acme" },
        },
        {
          name: "channels_list",
          arguments: { channel_types: "im,mpim", limit: 999, query: "acme" },
        },
      ]);
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("names mentioned people, looking each one up once per source", () => {
    const hub = makeHub();
    return Effect.gen(function* () {
      const service = yield* comms;
      const read = service.messages({ sourceId: slackWork.id, conversationId: "C0700000002" });
      const first = yield* read;
      yield* read;
      const text = first.messages.at(-1)!.text;
      assert.isTrue(text.startsWith("<@U0900000001|Lee Park>,"));
      assert.include(text, "Sam O'Neil agrees.\n[file: backlog.png]");
      assert.deepStrictEqual(
        hub.calls.filter((call) => call.name === "users_search"),
        [{ name: "users_search", arguments: { query: "U0900000001", limit: 1 } }],
      );
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("reads a thread by its parent and pages history by cursor", () => {
    const hub = makeHub();
    return Effect.gen(function* () {
      const service = yield* comms;
      const thread = yield* service.messages({
        sourceId: slackWork.id,
        conversationId: "C0700000002",
        threadId: "1796374683.685249",
      });
      assert.strictEqual(thread.messages.length, 2);
      yield* service.messages({
        sourceId: slackWork.id,
        conversationId: "C0700000002",
        cursor: "abc",
      });
      assert.deepStrictEqual(hub.calls, [
        {
          name: "conversations_replies",
          arguments: { channel_id: "C0700000002", thread_ts: "1796374683.685249", limit: "200" },
        },
        { name: "conversations_history", arguments: { channel_id: "C0700000002", cursor: "abc" } },
        { name: "users_search", arguments: { query: "U0900000001", limit: 1 } },
      ]);
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("fails send with send_disabled when the add-message tool is off", () => {
    const hub = makeHub();
    return Effect.gen(function* () {
      const error = yield* (yield* comms)
        .send({ sourceId: slackWork.id, conversationId: "C0700000002", text: "hi" })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "send_disabled");
      assert.strictEqual(error.message, SLACK_SEND_DISABLED);
      assert.deepStrictEqual(hub.calls, []);
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("sends a thread reply with the thread's ts", () => {
    const hub = makeHub({ tools: [...SLACK_TOOLS, "conversations_add_message"] });
    return Effect.gen(function* () {
      const result = yield* (yield* comms).send({
        sourceId: slackWork.id,
        conversationId: "C0700000002",
        threadId: "1796374683.685249",
        text: "On it",
      });
      assert.deepStrictEqual(result, { messageId: "1796380000.000100" });
      assert.deepStrictEqual(hub.calls, [
        {
          name: "conversations_add_message",
          arguments: {
            channel_id: "C0700000002",
            thread_ts: "1796374683.685249",
            payload: "On it",
            content_type: "text/markdown",
          },
        },
      ]);
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("marks a conversation read up to a message", () => {
    const hub = makeHub();
    return Effect.gen(function* () {
      const result = yield* (yield* comms).markRead({
        sourceId: slackWork.id,
        conversationId: "C0700000002",
        upToMessageId: "1796374683.685249",
      });
      assert.deepStrictEqual(result, {});
      assert.deepStrictEqual(hub.calls, [
        {
          name: "conversations_mark",
          arguments: { channel_id: "C0700000002", ts: "1796374683.685249" },
        },
      ]);
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("answers send_disabled for drafts on Slack", () => {
    const hub = makeHub();
    return Effect.gen(function* () {
      const error = yield* (yield* comms)
        .saveDraft({ sourceId: slackWork.id, conversationId: "C0700000002", text: "hi" })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "send_disabled");
    }).pipe(Effect.provide(makeLayer([slackWork], hub)));
  });

  it.effect("maps hub and tool failures to CommsError reasons", () => {
    return Effect.gen(function* () {
      const read = (hub: ReturnType<typeof makeHub>, sourceId: string = slackWork.id) =>
        Effect.flatMap(comms, (service) =>
          service.conversations({ sourceId: sourceId as McpServerId }),
        ).pipe(Effect.flip, Effect.provide(makeLayer([slackWork], hub)));
      assert.strictEqual((yield* read(makeHub(), "missing")).reason, "not_found");
      assert.strictEqual(
        (yield* read(makeHub({ openError: "rejected_credential" }))).reason,
        "needs_sign_in",
      );
      assert.strictEqual(
        (yield* read(makeHub({ openError: "unavailable" }))).reason,
        "unavailable",
      );
      const toolError = yield* read(makeHub({ toolError: "channel_not_found" }));
      assert.strictEqual(toolError.reason, "upstream_error");
      assert.strictEqual(toolError.detail, "channel_not_found");
    });
  });
});
