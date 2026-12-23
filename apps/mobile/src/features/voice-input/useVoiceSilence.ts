import { useEffect, useEffectEvent } from "react";
import type { SharedValue } from "react-native-reanimated";

export function createVoiceDetector() {
  const samples: number[] = [];
  let threshold = 0.1;
  let lastSpeech: number | undefined;
  return (level: number, elapsedMs: number) => {
    if (elapsedMs >= 120_000) return "timeout";
    if (lastSpeech !== undefined) {
      if (level > threshold) lastSpeech = elapsedMs;
      return elapsedMs - lastSpeech >= 1_600 ? "finish" : "listen";
    }

    samples.push(level);
    if (samples.length > 30) samples.shift();

    // Estimate background from the quietest fifth of recent samples. Recheck
    // earlier peaks so someone speaking immediately doesn't become the baseline.
    if (samples.length >= 6) {
      const floor = [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 5)] ?? 0;
      threshold = Math.max(0.1, floor * 1.6);
      if (samples.filter((sample) => sample > threshold).length >= 3) {
        lastSpeech = elapsedMs;
      }
    }
    if (lastSpeech === undefined && elapsedMs >= 20_000) return "timeout";
    return "listen";
  };
}

export function useVoiceSilence(
  recording: boolean,
  levels: SharedValue<ReadonlyArray<number>>,
  onFinish: () => void,
  onTimeout: () => void,
): void {
  const finish = useEffectEvent(onFinish);
  const timeout = useEffectEvent(onTimeout);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Sample the recorder's shared waveform without rendering on each meter tick.
  useEffect(() => {
    if (!recording) return;
    const detect = createVoiceDetector();
    const start = performance.now();
    const timer = setInterval(() => {
      const action = detect(levels.get().at(-1) ?? 0, performance.now() - start);
      if (action === "listen") return;
      clearInterval(timer);
      if (action === "finish") finish();
      else timeout();
    }, 100);
    return () => clearInterval(timer);
  }, [recording, levels]);
}
