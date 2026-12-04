import { describe, expect, it } from "vite-plus/test";

import { appendToPrompt, formatCommsHandoff } from "./commsHandoff";

describe("formatCommsHandoff", () => {
  it("quotes the source, conversation, authors, times and text", () => {
    expect(
      formatCommsHandoff({
        sourceKind: "slack",
        sourceName: "slack-work",
        conversationName: "#eng-support",
        inThread: true,
        messages: [
          {
            id: "1",
            author: "Marco Rossi",
            time: "2026-12-04T09:12:00Z",
            text: "CSV export is missing rows.\nSince Monday.",
          },
          { id: "2", author: "Sara Bianchi", time: "2026-12-04T09:20:00Z", text: "Confirmed." },
        ],
      }),
    ).toBe(
      [
        "> **Slack · slack-work · Thread in #eng-support**",
        ">",
        "> **Marco Rossi** · 2026-12-04 09:12 UTC",
        "> CSV export is missing rows.",
        "> Since Monday.",
        ">",
        "> **Sara Bianchi** · 2026-12-04 09:20 UTC",
        "> Confirmed.",
      ].join("\n"),
    );
  });

  it("appends below an existing draft", () => {
    expect(appendToPrompt("", "> q")).toBe("> q\n");
    expect(appendToPrompt("Look at this:\n\n", "> q")).toBe("Look at this:\n\n> q\n");
  });
});
