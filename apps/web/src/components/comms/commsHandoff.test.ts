import { describe, expect, it } from "vite-plus/test";

import { appendToPrompt, formatCommsHandoff } from "./commsHandoff";

describe("formatCommsHandoff", () => {
  it("quotes the source, conversation, authors, local times and cleaned text", () => {
    expect(
      formatCommsHandoff({
        sourceKind: "slack",
        sourceName: "slack-work",
        conversationName: "#eng-support",
        inThread: true,
        timeZone: "Europe/Rome",
        messages: [
          {
            id: "1",
            author: "Marco Rossi",
            time: "2026-12-04T09:12:00Z",
            text: "<@U1|Lee Park> CSV export is *missing* rows, see <https://a.test/x|the log>.\nSince Monday. F0CL47JCA02",
          },
          { id: "2", author: "Sara Bianchi", time: "2026-12-04T09:20:00Z", text: "Confirmed." },
        ],
      }),
    ).toBe(
      [
        "> **Slack · slack-work · Thread in #eng-support**",
        ">",
        "> **Marco Rossi** · 2026-12-04 10:12 GMT+1",
        "> **@Lee Park** CSV export is missing rows, see the log (https://a.test/x).",
        "> Since Monday. [file]",
        ">",
        "> **Sara Bianchi** · 2026-12-04 10:20 GMT+1",
        "> Confirmed.",
      ].join("\n"),
    );
  });

  it("appends below an existing draft", () => {
    expect(appendToPrompt("", "> q")).toBe("> q\n");
    expect(appendToPrompt("Look at this:\n\n", "> q")).toBe("Look at this:\n\n> q\n");
  });
});
