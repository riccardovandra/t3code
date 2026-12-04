import type {
  CommsConversation,
  CommsMessage,
  CommsSource,
  EnvironmentId,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { Fragment, useState } from "react";

import { useClientSettings } from "../../hooks/useSettings";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatDayAwareTimestamp } from "../../timestampFormat";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { splitCommsText } from "./commsText";

export interface CommsMessageActions {
  readonly onAddToComposer: (messages: ReadonlyArray<CommsMessage>) => void;
  readonly onNewThread: (messages: ReadonlyArray<CommsMessage>) => void;
  readonly onOpenThread: (message: CommsMessage) => void;
}

/**
 * Picks the detail view by conversation kind. Owner seam for slice S2: the
 * `mail-thread` branch becomes the mail detail view (subject, To, Reply all).
 */
export function CommsMessageList(
  props: {
    readonly environmentId: EnvironmentId;
    readonly source: CommsSource;
    readonly conversation: CommsConversation;
    readonly threadId: string | undefined;
  } & CommsMessageActions,
) {
  switch (props.conversation.kind) {
    case "mail-thread":
      return (
        <p className="p-3 text-xs text-muted-foreground">
          <T>Mail is not supported here yet.</T>
        </p>
      );
    case "channel":
    case "dm":
    case "group":
      return props.threadId ? (
        <ChatThread {...props} threadId={props.threadId} />
      ) : (
        <ChatHistory key={props.conversation.id} {...props} />
      );
  }
}

/** History pages, newest first in `cursors`; each older page renders above the newer one. */
function ChatHistory(
  props: {
    readonly environmentId: EnvironmentId;
    readonly source: CommsSource;
    readonly conversation: CommsConversation;
  } & CommsMessageActions,
) {
  const [cursors, setCursors] = useState<ReadonlyArray<string | undefined>>([undefined]);
  return (
    <div className="flex min-h-0 flex-1 flex-col-reverse overflow-y-auto py-1.5">
      <div className="flex flex-col">
        {cursors.toReversed().map((cursor, index) => (
          <HistoryPage
            key={cursor ?? "latest"}
            {...props}
            cursor={cursor}
            oldest={index === 0}
            onLoadOlder={(next) => setCursors((current) => [...current, next])}
          />
        ))}
      </div>
    </div>
  );
}

function HistoryPage(
  props: {
    readonly environmentId: EnvironmentId;
    readonly source: CommsSource;
    readonly conversation: CommsConversation;
    readonly cursor: string | undefined;
    readonly oldest: boolean;
    readonly onLoadOlder: (cursor: string) => void;
  } & CommsMessageActions,
) {
  const query = useEnvironmentQuery(
    serverEnvironment.commsMessages({
      environmentId: props.environmentId,
      input: {
        sourceId: props.source.id,
        conversationId: props.conversation.id,
        ...(props.cursor ? { cursor: props.cursor } : {}),
      },
    }),
  );
  const nextCursor = query.data?.nextCursor ?? null;
  return (
    <>
      {props.oldest && nextCursor ? (
        <div className="flex justify-center py-1">
          <Button size="xs" variant="ghost-muted" onClick={() => props.onLoadOlder(nextCursor)}>
            <T>Load older</T>
          </Button>
        </div>
      ) : null}
      <QueryState query={query} empty={props.cursor === undefined} />
      {(query.data?.messages ?? []).map((message) => (
        <MessageRow key={message.id} message={message} showThreadLink {...props} />
      ))}
    </>
  );
}

function ChatThread(
  props: {
    readonly environmentId: EnvironmentId;
    readonly source: CommsSource;
    readonly conversation: CommsConversation;
    readonly threadId: string;
  } & CommsMessageActions,
) {
  const query = useEnvironmentQuery(
    serverEnvironment.commsMessages({
      environmentId: props.environmentId,
      input: {
        sourceId: props.source.id,
        conversationId: props.conversation.id,
        threadId: props.threadId,
      },
    }),
  );
  const messages = query.data?.messages ?? [];
  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto py-1.5">
      <QueryState query={query} empty />
      {messages.map((message) => (
        <MessageRow key={message.id} message={message} showThreadLink={false} {...props} />
      ))}
      {messages.length > 0 ? (
        <div className="px-2.5 py-1.5">
          <Button size="xs" variant="outline" onClick={() => props.onAddToComposer(messages)}>
            <T>Add whole thread to composer</T>
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function QueryState(props: {
  readonly query: {
    readonly isPending: boolean;
    readonly error: string | null;
    readonly data: unknown;
  };
  readonly empty: boolean;
}) {
  if (props.query.error) {
    return <p className="px-3 py-2 text-xs text-destructive">{props.query.error}</p>;
  }
  if (props.query.data === null && props.query.isPending) {
    return (
      <div className="flex justify-center py-3">
        <Spinner />
      </div>
    );
  }
  const data = props.query.data as { readonly messages?: ReadonlyArray<unknown> } | null;
  if (props.empty && data?.messages?.length === 0) {
    return (
      <p className="px-3 py-2 text-xs text-muted-foreground">
        <T>No recent messages.</T>
      </p>
    );
  }
  return null;
}

function MessageRow(
  props: {
    readonly message: CommsMessage;
    readonly showThreadLink: boolean;
  } & CommsMessageActions,
) {
  const gt = useGT();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const { message } = props;
  const startsThread = props.showThreadLink && message.threadId === message.id;
  return (
    <article className="group relative px-2.5 py-1.5 hover:bg-accent/50 focus-within:bg-accent/50">
      <header className="flex items-baseline gap-1.5 pr-1 text-xs">
        <span className="truncate font-semibold">{message.author}</span>
        <time dateTime={message.time} className="shrink-0 text-3xs text-muted-foreground">
          {formatDayAwareTimestamp(message.time, timestampFormat)}
        </time>
      </header>
      <p className="mt-0.5 text-xs leading-relaxed break-words whitespace-pre-wrap">
        {splitCommsText(message.text).map((part) =>
          part.href ? (
            <a
              key={part.start}
              href={part.href}
              target="_blank"
              rel="noreferrer"
              className="text-info-foreground underline-offset-2 hover:underline"
            >
              {part.text}
            </a>
          ) : part.mention ? (
            <span key={part.start} className="font-medium text-info-foreground">
              {part.text}
            </span>
          ) : part.strong ? (
            <strong key={part.start} className="font-semibold">
              {part.text}
            </strong>
          ) : (
            <Fragment key={part.start}>{part.text}</Fragment>
          ),
        )}
      </p>
      {startsThread ? (
        <Button
          size="micro"
          variant="link"
          onClick={() => props.onOpenThread(message)}
          aria-label={gt("Open thread")}
        >
          {message.replyCount
            ? gt("{count, plural, one {{count} reply} other {{count} replies}}", {
                count: message.replyCount,
              })
            : gt("View thread")}
        </Button>
      ) : null}
      <div className="absolute top-1 right-1.5 hidden gap-1 group-focus-within:flex group-hover:flex">
        <Button size="micro" variant="outline" onClick={() => props.onAddToComposer([message])}>
          <T>Add to composer</T>
        </Button>
        <Button size="micro" variant="outline" onClick={() => props.onNewThread([message])}>
          <T>New thread</T>
        </Button>
      </div>
    </article>
  );
}
