import { expect, it } from "vite-plus/test";

import { createVoiceDetector } from "./useVoiceSilence";

it("ignores steady background sound and a brief spike instead of submitting an empty turn", () => {
  const detect = createVoiceDetector();
  for (let tick = 1; tick < 200; tick++) {
    expect(detect(tick === 10 ? 0.8 : 0.17, tick * 100)).toBe("listen");
  }
  expect(detect(0.17, 20_000)).toBe("timeout");
});

it("waits for the end of speech across a thinking pause and a long phrase", () => {
  const detect = createVoiceDetector();
  for (let tick = 1; tick <= 80; tick++) {
    const speaking = (tick > 10 && tick < 20) || tick > 30;
    expect(detect(speaking ? 0.4 : 0.13, tick * 100)).toBe("listen");
  }
  expect(detect(0.13, 9_500)).toBe("listen");
  expect(detect(0.13, 9_600)).toBe("finish");
});
