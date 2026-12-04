import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type {
  CommsConversation,
  CommsMessage,
  CommsSource,
  EnvironmentId,
  ProjectId,
  ScopedThreadRef,
} from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import type { CommsLocation } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { RefreshIcon } from "../ui/refresh-icon";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { appendToPrompt, formatCommsHandoff } from "./commsHandoff";
import { CommsConversationList } from "./CommsConversationList";
import { CommsMessageList } from "./CommsMessageList";
import { CommsReplyBox } from "./CommsReplyBox";
import { useCommsSources } from "./useCommsSources";

export function CommsPanel(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly location: CommsLocation;
  readonly onNavigate: (location: CommsLocation) => void;
}) {
  const gt = useGT();
  const { sources, isPending, error } = useCommsSources(props.environmentId);
  const source = sources.find((entry) => entry.id === props.location.sourceId) ?? sources[0];

  if (!source) {
    return (
      <section aria-label={gt("Comms")} className="flex flex-1 items-center justify-center p-6">
        {isPending ? (
          <Spinner />
        ) : (
          <div className="max-w-xs text-center text-xs text-muted-foreground">
            <p className="mb-1 text-sm font-medium text-foreground">
              <T>No Slack connection</T>
            </p>
            <p>
              <T>
                Add a Slack MCP server in Settings → MCP servers, then reopen Comms to read and
                answer Slack here.
              </T>
            </p>
            {error ? <p className="mt-2 text-destructive">{error}</p> : null}
          </div>
        )}
      </section>
    );
  }
  return (
    <CommsSourceView
      key={source.id}
      {...props}
      sources={sources}
      source={source}
      location={source.id === props.location.sourceId ? props.location : { sourceId: source.id }}
    />
  );
}

/** Unread counts onto the listed conversations, plus unread ones the list left out. */
function withUnreadCounts(
  listed: ReadonlyArray<CommsConversation>,
  unread: ReadonlyArray<CommsConversation>,
): Array<CommsConversation> {
  const unreadById = new Map(unread.map((conversation) => [conversation.id, conversation]));
  const merged = listed.map((conversation) => {
    const counted = unreadById.get(conversation.id);
    unreadById.delete(conversation.id);
    return counted
      ? { ...conversation, unreadCount: counted.unreadCount, lastActivity: counted.lastActivity }
      : conversation;
  });
  return [...merged, ...unreadById.values()];
}

function CommsSourceView(props: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly sources: ReadonlyArray<CommsSource>;
  readonly source: CommsSource;
  readonly location: CommsLocation;
  readonly onNavigate: (location: CommsLocation) => void;
}) {
  const gt = useGT();
  const { environmentId, source, location } = props;
  const conversationsQuery = useEnvironmentQuery(
    serverEnvironment.commsConversations({ environmentId, input: { sourceId: source.id } }),
  );
  // The unread scan can take seconds, so the list shows first and counts fill in after.
  const unreadQuery = useEnvironmentQuery(
    serverEnvironment.commsConversations({
      environmentId,
      input: { sourceId: source.id, unread: true },
    }),
  );
  const conversations = withUnreadCounts(
    conversationsQuery.data?.conversations ?? [],
    unreadQuery.data?.conversations ?? [],
  );
  const unreadState =
    unreadQuery.data === null ? "checking" : unreadQuery.data.unreadKnown ? "known" : "unknown";
  // A conversation found by search is not in the first page, so the pick itself is kept.
  const [picked, setPicked] = useState<CommsConversation | null>(null);
  const conversation =
    conversations.find((entry) => entry.id === location.conversationId) ??
    (picked?.id === location.conversationId ? picked : undefined);
  const latestQuery = useEnvironmentQuery(
    conversation
      ? serverEnvironment.commsMessages({
          environmentId,
          input: { sourceId: source.id, conversationId: conversation.id },
        })
      : null,
  );
  const threadQuery = useEnvironmentQuery(
    conversation && location.threadId
      ? serverEnvironment.commsMessages({
          environmentId,
          input: {
            sourceId: source.id,
            conversationId: conversation.id,
            threadId: location.threadId,
          },
        })
      : null,
  );

  const refreshAll = () => {
    conversationsQuery.refresh();
    unreadQuery.refresh();
    if (conversation) latestQuery.refresh();
    if (location.threadId) threadQuery.refresh();
  };
  const refreshOnFocus = useEffectEvent(refreshAll);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus is an external event; Comms re-reads Slack when the user comes back.
  useEffect(() => {
    const onFocus = () => refreshOnFocus();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  // Viewing a conversation marks it read up to its newest message, once per message.
  const canMarkRead = useAtomValue(serverEnvironment.markCommsRead.permissionAtom(environmentId));
  const markRead = useAtomCommand(serverEnvironment.markCommsRead, {
    label: "mark Comms conversation read",
    reportFailure: false,
  });
  const newestId = latestQuery.data?.messages.at(-1)?.id;
  const markedRef = useRef<string | null>(null);
  const markViewedRead = useEffectEvent((conversationId: string, upToMessageId: string) => {
    void markRead({
      environmentId,
      input: { sourceId: source.id, conversationId, upToMessageId },
    }).then((result) => {
      if (result._tag === "Success") unreadQuery.refresh();
    });
  });
  const unread = (conversation?.unreadCount ?? 0) > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reading a conversation tells Slack it was read, as the Slack app does.
  useEffect(() => {
    if (!canMarkRead || !unread || !conversation || !newestId) return;
    const key = `${conversation.id}:${newestId}`;
    if (markedRef.current === key) return;
    markedRef.current = key;
    markViewedRead(conversation.id, newestId);
  }, [canMarkRead, unread, conversation, newestId]);

  const handoffBlock = (messages: ReadonlyArray<CommsMessage>) =>
    formatCommsHandoff({
      sourceKind: source.kind,
      sourceName: source.name,
      conversationName: conversation?.name ?? "",
      inThread: location.threadId !== undefined,
      messages,
    });
  const addToComposer = (messages: ReadonlyArray<CommsMessage>) => {
    const drafts = useComposerDraftStore.getState();
    const prompt = drafts.getComposerDraft(props.composerDraftTarget)?.prompt ?? "";
    drafts.setPrompt(props.composerDraftTarget, appendToPrompt(prompt, handoffBlock(messages)));
    toastManager.add({ type: "success", title: gt("Added to composer. Review and send.") });
  };
  const handleNewThread = useNewThreadHandler();
  const startThread = (messages: ReadonlyArray<CommsMessage>) => {
    if (!props.projectId) {
      toastManager.add({ type: "error", title: gt("Open a project thread to start a new one.") });
      return;
    }
    // Drafted, not sent: the user reviews the message before an agent spends a turn on it.
    void handleNewThread(scopeProjectRef(environmentId, props.projectId), {
      prompt: `${handoffBlock(messages)}\n`,
    });
  };

  const select = (next: CommsConversation) => {
    setPicked(next);
    props.onNavigate({ sourceId: source.id, conversationId: next.id });
  };
  const back = () =>
    props.onNavigate(
      location.threadId
        ? { sourceId: source.id, ...(conversation ? { conversationId: conversation.id } : {}) }
        : { sourceId: source.id },
    );
  const refreshing = conversationsQuery.isPending || latestQuery.isPending;

  return (
    <section aria-label={gt("Comms")} className="@container/comms flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <aside
          className={
            conversation
              ? "hidden min-h-0 w-56 shrink-0 flex-col border-r @xl/comms:flex"
              : "flex min-h-0 w-full flex-col @xl/comms:w-56 @xl/comms:shrink-0 @xl/comms:border-r"
          }
        >
          <div className="flex flex-wrap gap-1 p-2" role="group" aria-label={gt("Sources")}>
            {props.sources.map((entry) => (
              <Button
                key={entry.id}
                size="micro"
                variant={entry.id === source.id ? "default" : "outline"}
                aria-pressed={entry.id === source.id}
                onClick={() => props.onNavigate({ sourceId: entry.id })}
              >
                {entry.name}
              </Button>
            ))}
          </div>
          {conversationsQuery.error ? (
            <p className="px-3 py-2 text-xs text-destructive">{conversationsQuery.error}</p>
          ) : conversationsQuery.data === null ? (
            <div className="flex justify-center py-3">
              <Spinner />
            </div>
          ) : (
            <CommsConversationList
              environmentId={environmentId}
              sourceId={source.id}
              conversations={conversations}
              unreadState={unreadState}
              selectedId={conversation?.id}
              onSelect={select}
            />
          )}
        </aside>
        <div
          className={
            conversation
              ? "flex min-h-0 min-w-0 flex-1 flex-col"
              : "hidden min-h-0 min-w-0 flex-1 flex-col @xl/comms:flex"
          }
        >
          <header className="flex items-center gap-1.5 border-b px-2 py-1.5">
            {conversation ? (
              <span className={location.threadId ? "flex" : "flex @xl/comms:hidden"}>
                <Button size="icon-xs" variant="ghost" aria-label={gt("Back")} onClick={back}>
                  <ArrowLeftIcon />
                </Button>
              </span>
            ) : null}
            <h2 className="min-w-0 flex-1 truncate text-xs font-semibold">
              {conversation
                ? location.threadId
                  ? gt("Thread in {name}", { name: conversation.name })
                  : conversation.name
                : gt("Select a conversation")}
            </h2>
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={gt("Refresh")}
              disabled={refreshing}
              onClick={refreshAll}
            >
              <RefreshIcon refreshing={refreshing} />
            </Button>
          </header>
          {conversation ? (
            <>
              <CommsMessageList
                environmentId={environmentId}
                source={source}
                conversation={conversation}
                threadId={location.threadId}
                onAddToComposer={addToComposer}
                onNewThread={startThread}
                onOpenThread={(message) =>
                  props.onNavigate({
                    sourceId: source.id,
                    conversationId: conversation.id,
                    threadId: message.id,
                  })
                }
              />
              <CommsReplyBox
                key={`${conversation.id}:${location.threadId ?? ""}`}
                environmentId={environmentId}
                sourceId={source.id}
                conversationId={conversation.id}
                threadId={location.threadId}
                placeholder={
                  location.threadId
                    ? gt("Reply in thread…")
                    : gt("Message {name}", { name: conversation.name })
                }
                onSent={refreshAll}
              />
            </>
          ) : (
            <p className="p-3 text-xs text-muted-foreground">
              <T>Pick a conversation to read it here.</T>
            </p>
          )}
        </div>
      </div>
    </section>
  );
}
