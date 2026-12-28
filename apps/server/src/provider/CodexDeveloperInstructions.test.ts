import * as NodeAssert from "node:assert/strict";

import { t3CodeOrchestrationInstructions } from "@t3tools/provider-core/server/orchestrationInstructions";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  it("keeps every entry within Codex's per-entry cap with browser and device tools", () => {
    const context = buildCodexAdditionalContext(
      { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
      { browser: true, device: true, docsCloud: true },
    );

    for (const [key, entry] of Object.entries(context)) {
      // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
      const bytes = Buffer.byteLength(entry.value, "utf8");
      const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
      NodeAssert.ok(
        bytes <= limit,
        `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
      );
    }
  });

  it("points agents at the docs tools the session has", () => {
    const files = t3CodeOrchestrationInstructions();
    const cloud = t3CodeOrchestrationInstructions({ docsCloud: true });

    NodeAssert.doesNotMatch(files, /`create_doc`/);
    NodeAssert.match(files, /cannot write files, put it in your reply/);
    NodeAssert.match(cloud, /`create_doc`/);
    NodeAssert.match(cloud, /skeleton first/);
    for (const instructions of [files, cloud]) {
      NodeAssert.match(instructions, /`docs_open`/);
      NodeAssert.match(instructions, /`docs_comment_reply`/);
      NodeAssert.doesNotMatch(instructions, /`docs_create`/);
    }
  });
});
