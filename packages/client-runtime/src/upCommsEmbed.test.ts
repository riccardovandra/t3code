import { describe, expect, it } from "vite-plus/test";

import {
  EMBED_FEATURES,
  EMBED_PROTOCOL_VERSION,
  EMBED_SEND_TARGETS,
  type EmbedFrameMessage,
  type EmbedParentMessage,
  type EmbedSendToAgentMessage,
  MAX_EMBED_MESSAGE_TEXT,
  MAX_EMBED_MESSAGES,
  MAX_EMBED_NAME,
  MAX_EMBED_PATH,
  MAX_EMBED_TEXT,
  parseFrameMessage,
  refusedSendToAgentId,
} from "./upCommsEmbed.ts";

const sent: EmbedSendToAgentMessage = {
  type: "up-comms:send-to-agent",
  requestId: "r",
  target: "new-thread",
  sourceName: "work",
  sourceKind: "slack",
  conversationName: "general",
  inThread: true,
  permalink: "https://chat.example/p1",
  messages: [
    {
      id: "m",
      threadId: "t",
      author: "Dana",
      text: "Hi",
      time: "2026-12-04T10:00:00.000Z",
      replyCount: 2,
      permalink: "https://chat.example/p1",
      subject: "S",
      to: "Lee",
    },
  ],
  text: "> Hi",
};
const location: EmbedFrameMessage = {
  type: "up-comms:location",
  path: "/s/all/gmail%3A1/t1",
  sourceId: "gmail:1",
  conversationId: "t1",
  protocolVersion: 1,
};

// UP Comms ships separately and matches these values byte for byte. A failure here means
// deployed apps stop talking to each other: restore the value.
describe("UP Comms embed wire values", () => {
  it("pins the version, the names and what the host sends", () => {
    expect(EMBED_PROTOCOL_VERSION).toBe(1);
    expect(EMBED_FEATURES).toEqual(["send-to-agent"]);
    expect(EMBED_SEND_TARGETS).toEqual(["composer", "new-thread"]);
    // Typed samples: a renamed or new required field fails the type check.
    const messages: ReadonlyArray<EmbedParentMessage> = [
      { type: "up-comms:hello", features: ["send-to-agent"], protocolVersion: 1 },
      { type: "up-comms:navigate", path: "/settings" },
      { type: "up-comms:theme", appearance: "dark", colors: { canvas: "#000000" } },
      { type: "up-comms:sent-to-agent", requestId: "r", error: null },
    ];
    expect(messages).toHaveLength(4);
  });

  it("reads every field the app sends and drops unknown ones", () => {
    for (const message of [location, sent]) {
      expect(parseFrameMessage({ ...message, extra: true })).toEqual(message);
    }
  });
});

it("drops a message from the frame that is malformed or too big", () => {
  const message = sent.messages[0]!;
  for (const data of [
    null,
    "up-comms:location",
    { type: "t3-docs:location", path: "/" },
    { ...location, path: "//evil.example" },
    { ...location, path: "/\\evil.example" },
    { ...location, path: "https://evil.example" },
    { ...location, path: `/${"a".repeat(MAX_EMBED_PATH)}` },
    { ...sent, requestId: "" },
    { ...sent, target: "send-now" },
    { ...sent, sourceKind: "fax" },
    { ...sent, permalink: "javascript:alert(1)" },
    { ...sent, conversationName: "x".repeat(MAX_EMBED_NAME + 1) },
    { ...sent, text: "x".repeat(MAX_EMBED_TEXT + 1) },
    { ...sent, messages: [] },
    { ...sent, messages: Array.from({ length: MAX_EMBED_MESSAGES + 1 }, () => message) },
    { ...sent, messages: [{ ...message, text: "x".repeat(MAX_EMBED_MESSAGE_TEXT + 1) }] },
  ]) {
    expect(parseFrameMessage(data)).toBeNull();
  }
  expect(refusedSendToAgentId({ ...sent, target: "send-now" })).toBe("r");
  expect(refusedSendToAgentId({ ...sent, requestId: "x".repeat(101) })).toBeNull();
  expect(refusedSendToAgentId(location)).toBeNull();
});
