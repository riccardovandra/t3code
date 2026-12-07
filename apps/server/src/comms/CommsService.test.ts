// @effect-diagnostics-next-line nodeBuiltinImport:off - reads fixtures and lays out credential dirs synchronously.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// @effect-diagnostics-next-line nodeBuiltinImport:off - temp credential dirs for account discovery.
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";

import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ConfiguredMcpClients from "../mcp/ConfiguredMcpClients.ts";
import * as CommsService from "./CommsService.ts";
import { GOOGLE_SIGN_IN_NEEDED } from "./gmailSource.ts";
import { SLACK_SEND_DISABLED } from "./slackSource.ts";

const fixture = (name: string, extension = "csv") =>
  NodeFS.readFileSync(new URL(`./fixtures/${name}.${extension}`, import.meta.url), "utf8");

const stdio = (
  name: string,
  args: Array<string>,
  enabled = true,
  env: Record<string, string> = {},
): ConfiguredMcpClients.ConfiguredMcpServer => ({
  name: name as ConfiguredMcpClients.ConfiguredMcpServer["name"],
  enabled,
  transport: {
    type: "stdio",
    command: "/home/me/.local/share/ai-tools/run.sh",
    args,
    env: Object.entries(env).map(([key, value]) => ({ name: key, value, sensitive: false })),
  },
});

const SLACK_ARGS = [
  "slack-work",
  "--",
  "/opt/slack-mcp-server/1.3.0/slack-mcp-server",
  "--transport",
  "stdio",
];
const slackWork = stdio("slack-work", SLACK_ARGS);

const SLACK_TOOLS = [
  "channels_list",
  "conversations_unreads",
  "conversations_history",
  "conversations_replies",
  "conversations_mark",
];

/** A credentials dir holding `<email>.json` files (contents never read) and workspace-mcp's own state file. */
const credentialsDir = (emails: Array<string>) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "comms-google-"));
  for (const email of emails) NodeFS.writeFileSync(NodePath.join(dir, `${email}.json`), "{}");
  NodeFS.writeFileSync(NodePath.join(dir, "oauth_states.json"), "{}");
  return dir;
};

const GOOGLE_ARGS = [
  "google",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "--",
  "/home/me/.local/bin/uvx",
  "--offline",
  "--from",
  "workspace-mcp==2.1.0",
  "workspace-mcp",
  "--tools",
  "gmail",
  "drive",
];
const ME = "sam@me.example";
const google = stdio("google", GOOGLE_ARGS, true, {
  WORKSPACE_MCP_CREDENTIALS_DIR: credentialsDir([ME, "other@me.example"]),
});
const gmailId = `google:${ME}`;
const THREAD_ID = "1a1e86ba18db921a";

const TOOL_OUTPUT: Record<string, string | ((args: Record<string, unknown>) => string)> = {
  channels_list: (args) =>
    fixture(args["channel_types"] === "im,mpim" ? "channels_list_direct" : "channels_list"),
  users_search: fixture("users_search"),
  conversations_unreads: fixture("conversations_unreads"),
  conversations_history: fixture("conversations_history"),
  conversations_replies: fixture("conversations_replies"),
  conversations_mark: "Marked as read",
  search_gmail_messages: fixture("search_gmail_messages", "txt"),
  get_gmail_thread_content: fixture("get_gmail_thread_content", "txt"),
  send_gmail_message: "Email sent! Message ID: 19a0000000000001",
  draft_gmail_message: "Draft created! Draft ID: r-123456789",
  modify_gmail_message_labels: "Message labels updated successfully!",
  conversations_add_message:
    "MsgID,UserID,UserName,RealName,Channel,ThreadTs,Text,Time,Permalink,Cursor\n1796380000.000100,U1,me,Me,C0700000002,,hi,2026-12-04T10:00:00Z,,\n",
};

/** A Slack MCP session that records tool calls. */
const makeClients = (
  options: {
    tools?: Array<string>;
    openError?: ConfiguredMcpClients.ConfiguredMcpError["reason"];
    toolError?: string;
    outputs?: Record<string, string>;
  } = {},
) => {
  const calls: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  const opened: Array<string> = [];
  const open = (servers: ReadonlyArray<ConfiguredMcpClients.ConfiguredMcpServer>) =>
    ConfiguredMcpClients.ConfiguredMcpClients.of({
      servers: Effect.succeed(servers),
      open: (name) =>
        options.openError
          ? Effect.fail(
              new ConfiguredMcpClients.ConfiguredMcpError({
                server: name,
                reason: options.openError,
              }),
            )
          : Effect.sync(() => {
              opened.push(name);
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
                      return {
                        isError: true,
                        content: [{ type: "text", text: options.toolError }],
                      };
                    }
                    const output = options.outputs?.[call.name] ?? TOOL_OUTPUT[call.name] ?? "";
                    const text = typeof output === "function" ? output(call.arguments) : output;
                    return { content: [{ type: "text", text }] };
                  }),
              };
            }),
    });
  return {
    calls,
    opened,
    layer: (servers: ReadonlyArray<ConfiguredMcpClients.ConfiguredMcpServer>) =>
      Layer.succeed(ConfiguredMcpClients.ConfiguredMcpClients, open(servers)),
  };
};

const makeLayer = (
  servers: Array<ConfiguredMcpClients.ConfiguredMcpServer>,
  clients: ReturnType<typeof makeClients>,
) =>
  CommsService.layer.pipe(Layer.provide(clients.layer(servers)), Layer.provide(NodeServices.layer));

const comms = CommsService.CommsService;

describe("CommsService", () => {
  it("lists enabled slack-mcp-server settings servers as sources", () => {
    const sources = CommsService.commsSourcesFrom([
      slackWork,
      stdio("slack-off", SLACK_ARGS, false),
      stdio("google", ["google", "--", "uvx", "workspace-mcp", "--tools", "gmail"]),
      stdio("not-slack", ["slack-mcp-server-wrapper.sh"]),
      {
        ...slackWork,
        name: "http-slack" as ConfiguredMcpClients.ConfiguredMcpServer["name"],
        transport: { type: "http", url: "https://mcp.slack.com/mcp", headers: [] },
      },
    ]);
    assert.deepStrictEqual(sources, [
      { id: "slack-work", name: "slack-work", kind: "slack", serverName: "slack-work" },
    ]);
  });

  it("detects workspace-mcp servers that serve Gmail", () => {
    const kinds = (args: Array<string>) =>
      CommsService.commsSourcesFrom([stdio("g", args)], () => [
        { email: ME, credentialStamp: "1" },
      ]).map((s) => s.id);
    assert.deepStrictEqual(kinds(GOOGLE_ARGS), [`g:${ME}`]);
    assert.deepStrictEqual(kinds(["uvx", "workspace-mcp"]), [`g:${ME}`]);
    assert.deepStrictEqual(kinds(["uvx", "workspace-mcp", "--tools", "drive", "calendar"]), []);
    assert.deepStrictEqual(kinds(["uvx", "workspace-mcp-fork", "--tools", "gmail"]), []);
  });

  it.effect("lists one Gmail source per credentialed account, by file name only", () =>
    Effect.gen(function* () {
      const { sources } = yield* (yield* comms).sources;
      assert.deepStrictEqual(sources, [
        { id: "google:other@me.example", name: "Gmail · other@me.example", kind: "gmail" },
        { id: gmailId, name: `Gmail · ${ME}`, kind: "gmail" },
      ]);
    }).pipe(Effect.provide(makeLayer([google], makeClients()))),
  );

  it.effect("shows only USER_GOOGLE_EMAIL's account when the server sets one", () => {
    const pinned = stdio("google", GOOGLE_ARGS, true, {
      USER_GOOGLE_EMAIL: ME,
      WORKSPACE_MCP_CREDENTIALS_DIR: credentialsDir([ME, "other@me.example"]),
    });
    return Effect.gen(function* () {
      const { sources } = yield* (yield* comms).sources;
      assert.deepStrictEqual(
        sources.map((s) => s.id),
        [gmailId],
      );
    }).pipe(Effect.provide(makeLayer([pinned], makeClients())));
  });

  it.effect("lists no Gmail source without credentials", () => {
    const empty = stdio("google", GOOGLE_ARGS, true, {
      WORKSPACE_MCP_CREDENTIALS_DIR: NodePath.join(NodeOS.tmpdir(), "comms-google-missing"),
    });
    return Effect.gen(function* () {
      assert.deepStrictEqual((yield* (yield* comms).sources).sources, []);
    }).pipe(Effect.provide(makeLayer([empty], makeClients())));
  });

  it.effect("lists inbox threads for the source's account, unread on their own", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const service = yield* comms;
      const list = yield* service.conversations({ sourceId: gmailId });
      assert.deepStrictEqual(clients.opened, ["google"]);
      assert.deepStrictEqual(
        list.conversations.map((c) => [c.id, c.kind, c.unreadCount]),
        [
          ["1a23b8fa5c1d590b", "mail-thread", 0],
          [THREAD_ID, "mail-thread", 0],
          ["1a1d00000000beef", "mail-thread", 0],
        ],
      );
      const unread = yield* service.conversations({ sourceId: gmailId, unread: true });
      assert.isTrue(unread.unreadKnown);
      assert.strictEqual(unread.conversations[0]?.unreadCount, 1);
      yield* service.conversations({ sourceId: gmailId, query: "invoice" });
      assert.deepStrictEqual(
        clients.calls.map((call) => call.arguments),
        [
          { query: "in:inbox", user_google_email: ME, page_size: 30, include_headers: true },
          {
            query: "is:unread in:inbox",
            user_google_email: ME,
            page_size: 30,
            include_headers: true,
          },
          {
            query: "in:inbox invoice",
            user_google_email: ME,
            page_size: 30,
            include_headers: true,
          },
        ],
      );
    }).pipe(Effect.provide(makeLayer([google], clients)));
  });

  it.effect("reads a mail thread oldest first with subject and recipients", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const page = yield* (yield* comms).messages({ sourceId: gmailId, conversationId: THREAD_ID });
      assert.strictEqual(page.nextCursor, null);
      assert.deepStrictEqual(
        page.messages.map((m) => [m.author, m.to]),
        [
          ["Ana Pinto", "Sam Rossi, Bo Chen, sam@me.example"],
          ["Sam Rossi", "Ana Pinto"],
          ["Ana Pinto", "sam@me.example"],
        ],
      );
      assert.deepStrictEqual(clients.calls[0], {
        name: "get_gmail_thread_content",
        arguments: { thread_id: THREAD_ID, user_google_email: ME },
      });
    }).pipe(Effect.provide(makeLayer([google], clients)));
  });

  it.effect("sends a reply in the thread with in_reply_to and references", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const result = yield* (yield* comms).send({
        sourceId: gmailId,
        conversationId: THREAD_ID,
        text: "Recording it today.",
      });
      assert.deepStrictEqual(result, { messageId: "19a0000000000001" });
      assert.deepStrictEqual(clients.calls.at(-1), {
        name: "send_gmail_message",
        arguments: {
          user_google_email: ME,
          thread_id: THREAD_ID,
          to: "ana.pinto@client.example",
          subject: "Re: Designing the follow-up process",
          body: "Recording it today.",
          body_format: "plain",
          in_reply_to: "<CAK-third@mail.gmail.com>",
          references:
            "<CAK-first@mail.gmail.com> <CAK-second@mail.gmail.com> <CAK-third@mail.gmail.com>",
        },
      });
    }).pipe(Effect.provide(makeLayer([google], clients)));
  });

  it.effect("saves a reply-all draft with Cc from the thread", () => {
    // The thread's first message alone, whose To and Cc name everyone.
    const firstOnly = fixture("get_gmail_thread_content", "txt").split("=== Message 2 ===")[0]!;
    const clients = makeClients({ outputs: { get_gmail_thread_content: firstOnly } });
    return Effect.gen(function* () {
      const result = yield* (yield* comms).saveDraft({
        sourceId: gmailId,
        conversationId: THREAD_ID,
        text: "Draft answer",
        replyAll: true,
      });
      assert.deepStrictEqual(result, { draftId: "r-123456789" });
      const draft = clients.calls.at(-1)!;
      assert.strictEqual(draft.name, "draft_gmail_message");
      assert.strictEqual(draft.arguments["to"], "ana.pinto@client.example");
      assert.strictEqual(draft.arguments["cc"], "bo@client.example");
      assert.strictEqual(draft.arguments["in_reply_to"], "<CAK-first@mail.gmail.com>");
    }).pipe(Effect.provide(makeLayer([google], clients)));
  });

  it.effect("asks an expired Google account once, until its credentials change", () => {
    const dir = credentialsDir([ME]);
    const server = stdio("google", GOOGLE_ARGS, true, {
      WORKSPACE_MCP_CREDENTIALS_DIR: dir,
    });
    const clients = makeClients({
      toolError:
        "Error calling tool 'search_gmail_messages': **ACTION REQUIRED: Google Authentication Needed for Google Gmail for 'sam@me.example'**",
    });
    return Effect.gen(function* () {
      const service = yield* comms;
      const first = yield* service.conversations({ sourceId: gmailId }).pipe(Effect.flip);
      assert.strictEqual(first.reason, "needs_sign_in");
      assert.strictEqual(first.message, GOOGLE_SIGN_IN_NEEDED);
      const second = yield* service.conversations({ sourceId: gmailId }).pipe(Effect.flip);
      assert.strictEqual(second.reason, "needs_sign_in");
      assert.strictEqual(clients.calls.length, 1);
      // Signing in again rewrites the credentials file.
      NodeFS.utimesSync(NodePath.join(dir, `${ME}.json`), 2_000_000_000, 2_000_000_000);
      yield* service.conversations({ sourceId: gmailId }).pipe(Effect.flip);
      assert.strictEqual(clients.calls.length, 2);
    }).pipe(Effect.provide(makeLayer([server], clients)));
  });

  it.effect("marks a mail thread read by removing UNREAD from its unread messages", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      yield* (yield* comms).markRead({ sourceId: gmailId, conversationId: THREAD_ID });
      assert.deepStrictEqual(clients.calls, [
        {
          name: "search_gmail_messages",
          arguments: {
            query: "is:unread",
            user_google_email: ME,
            page_size: 50,
            include_headers: true,
          },
        },
        ...["1a233f4b1d7a2dfa", "1a1e86ba18db921a"].map((messageId) => ({
          name: "modify_gmail_message_labels",
          arguments: { user_google_email: ME, message_id: messageId, remove_label_ids: ["UNREAD"] },
        })),
      ]);
    }).pipe(Effect.provide(makeLayer([google], clients)));
  });

  it.effect("lists channels and DMs apart, then unread conversations on their own", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const service = yield* comms;
      const list = yield* service.conversations({ sourceId: slackWork.name });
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
        clients.calls.map((call) => call.arguments["channel_types"]),
        ["public_channel,private_channel", "im,mpim"],
      );
      const unread = yield* service.conversations({ sourceId: slackWork.name, unread: true });
      assert.isTrue(unread.unreadKnown);
      assert.deepStrictEqual(
        unread.conversations.map((c) => [c.id, c.unreadCount]),
        [
          ["C0700000002", 3],
          ["D0700000009", 1],
        ],
      );
      assert.deepStrictEqual(clients.opened, ["slack-work", "slack-work"]);
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("answers no unread counts when the unread scan fails", () => {
    const clients = makeClients({ toolError: "timeout" });
    return Effect.gen(function* () {
      const unread = yield* (yield* comms).conversations({
        sourceId: slackWork.name,
        unread: true,
      });
      assert.deepStrictEqual(unread, { conversations: [], unreadKnown: false });
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("searches channels and DMs by name", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const result = yield* (yield* comms).conversations({
        sourceId: slackWork.name,
        query: "acme",
      });
      assert.isFalse(result.unreadKnown);
      assert.deepStrictEqual(clients.calls, [
        {
          name: "channels_list",
          arguments: { channel_types: "public_channel,private_channel", limit: 999, query: "acme" },
        },
        {
          name: "channels_list",
          arguments: { channel_types: "im,mpim", limit: 999, query: "acme" },
        },
      ]);
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("names mentioned people, looking each one up once per source", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const service = yield* comms;
      const read = service.messages({ sourceId: slackWork.name, conversationId: "C0700000002" });
      const first = yield* read;
      yield* read;
      const text = first.messages.at(-1)!.text;
      assert.isTrue(text.startsWith("<@U0900000001|Lee Park>,"));
      assert.include(text, "Sam O'Neil agrees.\n[file: backlog.png]");
      assert.deepStrictEqual(
        clients.calls.filter((call) => call.name === "users_search"),
        [{ name: "users_search", arguments: { query: "U0900000001", limit: 1 } }],
      );
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("reads a thread by its parent and pages history by cursor", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const service = yield* comms;
      const thread = yield* service.messages({
        sourceId: slackWork.name,
        conversationId: "C0700000002",
        threadId: "1796374683.685249",
      });
      assert.strictEqual(thread.messages.length, 2);
      yield* service.messages({
        sourceId: slackWork.name,
        conversationId: "C0700000002",
        cursor: "abc",
      });
      assert.deepStrictEqual(clients.calls, [
        {
          name: "conversations_replies",
          arguments: { channel_id: "C0700000002", thread_ts: "1796374683.685249", limit: "200" },
        },
        { name: "conversations_history", arguments: { channel_id: "C0700000002", cursor: "abc" } },
        { name: "users_search", arguments: { query: "U0900000001", limit: 1 } },
      ]);
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("fails send with send_disabled when the add-message tool is off", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const error = yield* (yield* comms)
        .send({ sourceId: slackWork.name, conversationId: "C0700000002", text: "hi" })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "send_disabled");
      assert.strictEqual(error.message, SLACK_SEND_DISABLED);
      assert.deepStrictEqual(clients.calls, []);
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("sends a thread reply with the thread's ts", () => {
    const clients = makeClients({ tools: [...SLACK_TOOLS, "conversations_add_message"] });
    return Effect.gen(function* () {
      const result = yield* (yield* comms).send({
        sourceId: slackWork.name,
        conversationId: "C0700000002",
        threadId: "1796374683.685249",
        text: "On it",
      });
      assert.deepStrictEqual(result, { messageId: "1796380000.000100" });
      assert.deepStrictEqual(clients.calls, [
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
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("marks a conversation read up to a message", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const result = yield* (yield* comms).markRead({
        sourceId: slackWork.name,
        conversationId: "C0700000002",
        upToMessageId: "1796374683.685249",
      });
      assert.deepStrictEqual(result, {});
      assert.deepStrictEqual(clients.calls, [
        {
          name: "conversations_mark",
          arguments: { channel_id: "C0700000002", ts: "1796374683.685249" },
        },
      ]);
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("answers send_disabled for drafts on Slack", () => {
    const clients = makeClients();
    return Effect.gen(function* () {
      const error = yield* (yield* comms)
        .saveDraft({ sourceId: slackWork.name, conversationId: "C0700000002", text: "hi" })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "send_disabled");
    }).pipe(Effect.provide(makeLayer([slackWork], clients)));
  });

  it.effect("maps clients and tool failures to CommsError reasons", () => {
    return Effect.gen(function* () {
      const read = (clients: ReturnType<typeof makeClients>, sourceId: string = slackWork.name) =>
        Effect.flatMap(comms, (service) => service.conversations({ sourceId: sourceId })).pipe(
          Effect.flip,
          Effect.provide(makeLayer([slackWork], clients)),
        );
      assert.strictEqual((yield* read(makeClients(), "missing")).reason, "not_found");
      assert.strictEqual(
        (yield* read(makeClients({ openError: "rejected_credential" }))).reason,
        "needs_sign_in",
      );
      assert.strictEqual(
        (yield* read(makeClients({ openError: "unavailable" }))).reason,
        "unavailable",
      );
      const toolError = yield* read(makeClients({ toolError: "channel_not_found" }));
      assert.strictEqual(toolError.reason, "upstream_error");
      assert.strictEqual(toolError.detail, "channel_not_found");
    });
  });
});
