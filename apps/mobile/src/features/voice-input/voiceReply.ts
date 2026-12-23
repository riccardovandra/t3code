import { DEFAULT_READ_ALOUD_SETTINGS } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { uuidv4 } from "../../lib/uuid";
import { appAtomRegistry } from "../../state/atom-registry";
import { mobilePreferencesAtom } from "../../state/preferences";
import { readAloudController } from "../read-aloud/playback";

export function speakVoiceReply(text: string, onEnd: (completed: boolean) => void): () => void {
  const preferences = appAtomRegistry.get(mobilePreferencesAtom);
  const saved = AsyncResult.isSuccess(preferences) ? preferences.value.readAloud : undefined;
  // Voice mode can use the phone's voice without enabling read-aloud controls on every message.
  const settings =
    saved && saved.provider !== "off"
      ? saved
      : { ...DEFAULT_READ_ALOUD_SETTINGS, provider: "system" as const };
  const abort = new AbortController();
  const finish = (completed: boolean) => {
    if (!abort.signal.aborted) onEnd(completed);
  };
  void readAloudController
    .readToEnd(uuidv4(), text, settings, abort.signal)
    .then(finish, () => finish(false));
  return () => abort.abort();
}
