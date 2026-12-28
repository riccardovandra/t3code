import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CommsSourceId } from "@t3tools/contracts/comms";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";

export function CommsReplyBox(props: {
  readonly environmentId: EnvironmentId;
  readonly sourceId: CommsSourceId;
  /** Mail answers the sender or everyone, and can be saved as a draft instead. */
  readonly mail: boolean;
  readonly conversationId: string;
  readonly threadId: string | undefined;
  readonly placeholder: string;
  readonly onSent: () => void;
}) {
  const gt = useGT();
  const canSend = useAtomValue(
    serverEnvironment.sendCommsMessage.permissionAtom(props.environmentId),
  );
  const canDraft = useAtomValue(
    serverEnvironment.saveCommsDraft.permissionAtom(props.environmentId),
  );
  const send = useAtomCommand(serverEnvironment.sendCommsMessage, {
    label: "send Comms message",
    reportFailure: false,
  });
  const saveDraft = useAtomCommand(serverEnvironment.saveCommsDraft, {
    label: "save Comms draft",
    reportFailure: false,
  });
  const [text, setText] = useState("");
  const [replyAll, setReplyAll] = useState(false);
  const [busy, setBusy] = useState<"send" | "draft" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const submit = async (action: "send" | "draft") => {
    const body = text.trim();
    if (!body || busy) return;
    setBusy(action);
    setError(null);
    const input = {
      sourceId: props.sourceId,
      conversationId: props.conversationId,
      ...(props.threadId ? { threadId: props.threadId } : {}),
      text: body,
      ...(props.mail && replyAll ? { replyAll: true } : {}),
    };
    const result =
      action === "send"
        ? await send({ environmentId: props.environmentId, input })
        : await saveDraft({ environmentId: props.environmentId, input });
    setBusy(null);
    if (result._tag === "Success") {
      setText("");
      if (action === "draft") {
        toastManager.add({ type: "success", title: gt`Draft saved to Gmail.` });
      } else {
        props.onSent();
      }
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error && failure.message
        ? failure.message
        : action === "send"
          ? gt`The message could not be sent. Try again.`
          : gt`The draft could not be saved. Try again.`,
    );
  };

  if (!canSend) {
    return (
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">
        <T>Your access to this environment cannot send messages.</T>
      </p>
    );
  }
  const empty = !text.trim();
  return (
    <form
      className="flex flex-col gap-1.5 border-t p-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit("send");
      }}
    >
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
      <div className="flex items-end gap-1.5">
        <Textarea
          size="sm"
          rows={props.mail ? 3 : 2}
          value={text}
          placeholder={replyAll ? gt`Reply all…` : props.placeholder}
          aria-label={props.placeholder}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit("send");
            }
          }}
        />
        {props.mail ? null : (
          <Button type="submit" size="sm" disabled={empty || busy !== null}>
            <T>Send</T>
          </Button>
        )}
      </div>
      {props.mail ? (
        <div className="flex items-center gap-1">
          <div className="flex-1">
            <ToggleGroup
              aria-label={gt`Recipients`}
              variant="segmented"
              value={[replyAll ? "all" : "sender"]}
              onValueChange={(next) => {
                if (next[0] === "all" || next[0] === "sender") setReplyAll(next[0] === "all");
              }}
            >
              <Toggle value="sender">
                <T context="verb, answer only the sender">Reply</T>
              </Toggle>
              <Toggle value="all">
                <T>Reply all</T>
              </Toggle>
            </ToggleGroup>
          </div>
          {canDraft ? (
            <Button
              type="button"
              size="xs"
              variant="outline"
              disabled={empty || busy !== null}
              onClick={() => void submit("draft")}
            >
              <T>Save draft</T>
            </Button>
          ) : null}
          <Button type="submit" size="xs" disabled={empty || busy !== null}>
            <T>Send</T>
          </Button>
        </div>
      ) : null}
    </form>
  );
}
