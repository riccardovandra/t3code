import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId, McpServerId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";

export function CommsReplyBox(props: {
  readonly environmentId: EnvironmentId;
  readonly sourceId: McpServerId;
  readonly conversationId: string;
  readonly threadId: string | undefined;
  readonly placeholder: string;
  readonly onSent: () => void;
}) {
  const gt = useGT();
  const canSend = useAtomValue(
    serverEnvironment.sendCommsMessage.permissionAtom(props.environmentId),
  );
  const send = useAtomCommand(serverEnvironment.sendCommsMessage, {
    label: "send Comms message",
    reportFailure: false,
  });
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const body = text.trim();
    if (!body || sending) return;
    setSending(true);
    setError(null);
    const result = await send({
      environmentId: props.environmentId,
      input: {
        sourceId: props.sourceId,
        conversationId: props.conversationId,
        ...(props.threadId ? { threadId: props.threadId } : {}),
        text: body,
      },
    });
    setSending(false);
    if (result._tag === "Success") {
      setText("");
      props.onSent();
      return;
    }
    const failure = squashAtomCommandFailure(result);
    setError(
      failure instanceof Error && failure.message
        ? failure.message
        : gt("The message could not be sent. Try again."),
    );
  };

  if (!canSend) {
    return (
      <p className="border-t px-3 py-2 text-xs text-muted-foreground">
        <T>Your access to this environment cannot send messages.</T>
      </p>
    );
  }
  return (
    <form
      className="flex flex-col gap-1.5 border-t p-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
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
          rows={2}
          value={text}
          placeholder={props.placeholder}
          aria-label={props.placeholder}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              void submit();
            }
          }}
        />
        <Button type="submit" size="sm" disabled={!text.trim() || sending}>
          <T>Send</T>
        </Button>
      </div>
    </form>
  );
}
