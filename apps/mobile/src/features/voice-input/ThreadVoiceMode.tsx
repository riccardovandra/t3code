import { useIsFocused } from "@react-navigation/native";
import type { MessageId, ScopedThreadRef } from "@t3tools/contracts";
import { useGT } from "gt-react-native";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { AppState, View } from "react-native";
import { ComposerActionButton, ComposerInlineControl } from "../../components/ComposerToolbar";
import { AppText } from "../../components/ui/AppText";
import { getComposerDraftSnapshot } from "../../state/use-composer-drafts";
import { useQuietThreadStructure } from "../../state/use-thread-detail";
import type { useVoiceInputController } from "./useVoiceInputController";
import { useVoiceSilence } from "./useVoiceSilence";
import { speakVoiceReply } from "./voiceReply";

type Step = "listen" | "submit" | "wait";

export function ThreadVoiceMode(props: {
  readonly target: ScopedThreadRef;
  readonly draftKey: string;
  readonly voice: ReturnType<typeof useVoiceInputController>;
  readonly busy: boolean;
  readonly send: (followUp: undefined, valid: () => boolean) => Promise<MessageId | null>;
  readonly close: () => void;
}) {
  const gt = useGT();
  const focused = useIsFocused();
  const { voice, close, draftKey } = props;
  const [step, setStep] = useState<Step>("listen");
  const [messageId, setMessageId] = useState<MessageId | null>(null);
  const projection = useQuietThreadStructure(step === "wait" ? props.target : null)?.projection;
  const run = projection?.runs.findLast((item) => item.userMessageId === messageId);
  const reply =
    run?.status === "completed"
      ? projection?.messages.findLast(
          (item) =>
            item.runId === run.id &&
            item.role === "assistant" &&
            !item.streaming &&
            item.text.trim(),
        )?.text
      : undefined;
  const spoken = props.busy ? undefined : reply;
  const active = useRef(false);
  const foreground = () => active.current && AppState.currentState === "active";
  const end = () => {
    active.current = false;
    close();
  };
  const stop = useEffectEvent(end);
  const discard = voice.discard;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Release this thread's recorder and invalidate pending sends on exit.
  useEffect(() => {
    active.current = true;
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") stop();
    });
    return () => {
      active.current = false;
      subscription.remove();
      discard();
    };
  }, [discard]);

  const listen = useEffectEvent(() => {
    const draft = getComposerDraftSnapshot(draftKey);
    if (
      !foreground() ||
      props.busy ||
      draft.text ||
      draft.attachments.length ||
      draft.context ||
      !voice.isAvailable
    ) {
      stop();
      return;
    }
    voice.start();
  });
  const phase = voice.state.phase;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A new listen step starts one recording, including after playback.
  useEffect(() => {
    if (step !== "listen") return;
    const timer = setTimeout(listen, 200);
    return () => clearTimeout(timer);
  }, [step]);

  const submit = () => {
    if (!foreground() || props.busy || phase !== "recording") return end();
    setStep("submit");
    if (
      !voice.queueSend(() => {
        const text = getComposerDraftSnapshot(draftKey).text;
        const valid = () => {
          const draft = getComposerDraftSnapshot(draftKey);
          return (
            foreground() &&
            !!text.trim() &&
            !text.trimStart().startsWith("/") &&
            draft.text === text &&
            !draft.attachments.length &&
            !draft.context
          );
        };
        if (!valid()) return end();
        void props.send(undefined, valid).then(
          (id) => {
            if (!foreground()) return;
            if (!id) return end();
            setMessageId(id);
            setStep("wait");
          },
          () => {
            if (foreground()) end();
          },
        );
      })
    )
      end();
  };
  useVoiceSilence(step === "listen" && phase === "recording", voice.audioLevels, submit, end);

  const status = run?.status;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Follow only the run created by this recording and stop on intervention.
  useEffect(() => {
    if (
      !focused ||
      phase === "error" ||
      (step === "listen" && props.busy) ||
      (status && ["failed", "cancelled", "interrupted", "rolled_back", "waiting"].includes(status))
    ) {
      stop();
      return;
    }
  }, [focused, phase, props.busy, status, step]);

  const speak = useEffectEvent(() => {
    if (!foreground() || !spoken) return stop();
    return speakVoiceReply(spoken, (completed) => {
      if (!completed || !foreground()) return stop();
      setStep("listen");
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Cancelling playback must never reopen the microphone.
  useEffect(() => (spoken ? speak() : undefined), [spoken]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Bound preparation, transcription and stalled turns.
  useEffect(() => {
    if (spoken || (step === "listen" && phase === "recording")) return;
    const timer = setTimeout(stop, step === "wait" ? 300000 : 60000);
    return () => clearTimeout(timer);
  }, [step, phase, spoken]);

  return (
    <View className="flex-row items-center gap-2">
      {spoken ? (
        <ComposerInlineControl
          label={gt`Interrupt`}
          showChevron={false}
          onPress={() => setStep("listen")}
        />
      ) : step === "listen" && phase === "recording" ? (
        <ComposerInlineControl label={gt`Send now`} showChevron={false} onPress={submit} />
      ) : (
        <AppText className="text-xs text-foreground-muted">
          {step === "wait"
            ? gt`Waiting for reply`
            : step === "submit"
              ? gt`Transcribing…`
              : gt`Starting…`}
        </AppText>
      )}
      <ComposerActionButton
        accessibilityLabel={gt`End voice mode`}
        icon="stop.fill"
        variant="danger"
        onPress={end}
      />
    </View>
  );
}
