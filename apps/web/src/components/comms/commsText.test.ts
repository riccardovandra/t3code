import { describe, expect, it } from "vite-plus/test";

import { splitCommsText } from "./commsText";

describe("splitCommsText", () => {
  it("turns Slack links and bare URLs into links and leaves the rest", () => {
    expect(splitCommsText("See <https://a.test/x|the doc> and https://b.test/y. <@U1> hi")).toEqual(
      [
        { start: 0, text: "See " },
        { start: 4, text: "the doc", href: "https://a.test/x" },
        { start: 30, text: " and " },
        { start: 35, text: "https://b.test/y", href: "https://b.test/y" },
        { start: 51, text: ". <@U1> hi" },
      ],
    );
  });

  it("links mailto addresses", () => {
    expect(splitCommsText("<mailto:a@b.test|a@b.test>")).toEqual([
      { start: 0, text: "a@b.test", href: "mailto:a@b.test" },
    ]);
  });

  it("uses the URL when a Slack link has no label", () => {
    expect(splitCommsText("<https://c.test>")).toEqual([
      { start: 0, text: "https://c.test", href: "https://c.test" },
    ]);
  });
});
