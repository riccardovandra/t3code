import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import type { CommsConversation, CommsMessage, CommsSource } from "@t3tools/contracts/comms";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT } from "gt-react";
import { ArrowLeftIcon, InboxIcon, MailIcon, MessagesSquareIcon } from "lucide-react";
import { type ReactNode, useEffect, useEffectEvent, useRef, useState } from "react";

import { type DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import type { CommsLocation } from "../../rightPanelStore";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia, EmptyTitle } from "../ui/empty";
import { Input } from "../ui/input";
import { RefreshIcon } from "../ui/refresh-icon";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { Spinner } from "../ui/spinner";
import { toastManager } from "../ui/toast";
import { appendToPrompt, formatCommsHandoff } from "./commsHandoff";
import {
  CommsConversationList,
  CommsListNote,
  CommsListSkeleton,
  ConversationKindIcon,
} from "./CommsConversationList";
import { CommsMessageList } from "./CommsMessageList";
import { COMMS_ALL_SOURCES, commsSourceLabel, withUnreadCounts } from "./commsInbox";
import { CommsInboxList } from "./CommsInboxList";
import { CommsReplyBox } from "./CommsReplyBox";
import { useCommsInbox } from "./useCommsInbox";
import { useCommsSources } from "./useCommsSources";

interface PanelProps {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId | null;
  readonly composerDraftTarget: ScopedThreadRef | DraftId;
  readonly location: CommsLocation;
  readonly onNavigate: (location: CommsLocation) => void;
}

/** The open conversation: where it lives, and the thread in it when one is open. */
interface OpenConversation {
  readonly source: CommsSource;
  readonly conversationId: string;
  readonly threadId: string | undefined;
}

export function CommsPanel(props: PanelProps) {
  const gt = useGT();
  const { sources, isPending, error } = useCommsSources(props.environmentId);
  // A conversation found by search is not in the first page, so the pick itself is kept.
  const [picked, setPicked] = useState<CommsConversation | null>(null);

  if (sources.length === 0) {
    return (
      <section aria-label={gt`Comms`} className="flex flex-1">
        {isPending ? (
          <div className="flex flex-1 items-center justify-center">
            <Spinner />
          </div>
        ) : (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No Slack or Gmail connection</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>
                  Add a Slack or Google MCP server in Settings → Tools, then reopen Comms to read
                  and answer Slack and Gmail here.
                </T>
              </EmptyDescription>
              {error ? <EmptyDescription>{error}</EmptyDescription> : null}
            </EmptyHeader>
          </Empty>
        )}
      </section>
    );
  }

  const { location } = props;
  // Older saved locations name the list by `sourceId` alone, with "all" for every source.
  const requestedView = location.view ?? location.sourceId;
  const view =
    requestedView === COMMS_ALL_SOURCES && sources.length > 1
      ? COMMS_ALL_SOURCES
      : (sources.find((source) => source.id === requestedView)?.id ??
        (sources.length > 1 ? COMMS_ALL_SOURCES : sources[0]!.id));
  const openSource = sources.find((source) => source.id === location.sourceId);
  const open: OpenConversation | null =
    openSource && location.conversationId
      ? {
          source: openSource,
          conversationId: location.conversationId,
          threadId: location.threadId,
        }
      : null;

  const selectConversation = (source: CommsSource, conversation: CommsConversation) => {
    setPicked(conversation);
    props.onNavigate({ view, sourceId: source.id, conversationId: conversation.id });
  };
  const listProps = {
    environmentId: props.environmentId,
    sources,
    view,
    open,
    onView: (next: string) => props.onNavigate({ view: next }),
    onSelect: selectConversation,
  };

  return (
    <section aria-label={gt`Comms`} className="@container/comms flex min-h-0 flex-1">
      <aside
        className={
          open
            ? "hidden min-h-0 w-72 shrink-0 flex-col border-r @xl/comms:flex @4xl/comms:w-80"
            : "flex min-h-0 w-full flex-col @xl/comms:w-72 @xl/comms:shrink-0 @xl/comms:border-r @4xl/comms:w-80"
        }
      >
        {view === COMMS_ALL_SOURCES ? (
          <AllList key={view} {...listProps} />
        ) : (
          <SourceList key={view} {...listProps} source={sources.find((s) => s.id === view)!} />
        )}
      </aside>
      <div
        className={
          open
            ? "flex min-h-0 min-w-0 flex-1 flex-col"
            : "hidden min-h-0 min-w-0 flex-1 flex-col @xl/comms:flex"
        }
      >
        {open ? (
          <ReadingPane
            key={`${open.source.id}\n${open.conversationId}`}
            {...props}
            open={open}
            picked={picked?.id === open.conversationId ? picked : null}
            onBack={() =>
              props.onNavigate(
                open.threadId
                  ? { view, sourceId: open.source.id, conversationId: open.conversationId }
                  : { view },
              )
            }
            onOpenThread={(threadId) =>
              props.onNavigate({
                view,
                sourceId: open.source.id,
                conversationId: open.conversationId,
                threadId,
              })
            }
          />
        ) : (
          <Empty size="compact">
            <EmptyHeader>
              <EmptyMedia variant="icon">
                <InboxIcon />
              </EmptyMedia>
              <EmptyTitle>
                <T>No conversation open</T>
              </EmptyTitle>
              <EmptyDescription>
                <T>Pick a conversation from the list to read and answer it here.</T>
              </EmptyDescription>
            </EmptyHeader>
          </Empty>
        )}
      </div>
    </section>
  );
}

/** Re-reads Comms when the user comes back to the window, as the Slack and Gmail apps do. */
function useRefreshOnFocus(refresh: () => void) {
  const onFocus = useEffectEvent(refresh);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- window focus is an external event; Comms re-reads its sources when the user comes back.
  useEffect(() => {
    const listener = () => onFocus();
    window.addEventListener("focus", listener);
    return () => window.removeEventListener("focus", listener);
  }, []);
}

interface ListProps {
  readonly environmentId: EnvironmentId;
  readonly sources: ReadonlyArray<CommsSource>;
  readonly view: string;
  readonly open: OpenConversation | null;
  readonly onView: (view: string) => void;
  readonly onSelect: (source: CommsSource, conversation: CommsConversation) => void;
}

function SourceIcon(props: { readonly kind: CommsSource["kind"] }) {
  return props.kind === "gmail" ? <MailIcon aria-hidden /> : <MessagesSquareIcon aria-hidden />;
}

/** Which list the pane shows: every source together, or one account. */
function ViewPicker(props: {
  readonly sources: ReadonlyArray<CommsSource>;
  readonly view: string;
  readonly onView: (view: string) => void;
}) {
  const gt = useGT();
  const allLabel = gt({ context: "every Comms source in one list" })`All inboxes`;
  const groups = [
    { kind: "gmail" as const, label: gt`Mail` },
    { kind: "slack" as const, label: gt`Slack` },
  ]
    .map((group) => ({
      ...group,
      sources: props.sources.filter((source) => source.kind === group.kind),
    }))
    .filter((group) => group.sources.length > 0);
  const label = (view: string) => {
    const source = props.sources.find((entry) => entry.id === view);
    return (
      <span className="flex min-w-0 items-center gap-1.5">
        {source ? <SourceIcon kind={source.kind} /> : <InboxIcon aria-hidden />}
        <span className="truncate font-medium">{source ? commsSourceLabel(source) : allLabel}</span>
      </span>
    );
  };
  if (props.sources.length === 1) {
    return <div className="flex h-7 min-w-0 items-center px-2 text-xs">{label(props.view)}</div>;
  }
  return (
    <Select
      value={props.view}
      onValueChange={(next) => {
        if (typeof next === "string") props.onView(next);
      }}
    >
      <SelectTrigger
        aria-label={gt`Inbox`}
        size="compact"
        variant="ghost"
        className="w-auto min-w-0"
      >
        <SelectValue>{(value: string) => label(value)}</SelectValue>
      </SelectTrigger>
      <SelectPopup align="start" alignItemWithTrigger={false}>
        <SelectItem value={COMMS_ALL_SOURCES}>{label(COMMS_ALL_SOURCES)}</SelectItem>
        {groups.map((group) => (
          <SelectGroup key={group.kind}>
            <SelectGroupLabel>{group.label}</SelectGroupLabel>
            {group.sources.map((source) => (
              <SelectItem key={source.id} value={source.id}>
                {label(source.id)}
              </SelectItem>
            ))}
          </SelectGroup>
        ))}
      </SelectPopup>
    </Select>
  );
}

/** The list pane's frame: inbox picker and refresh, then the filter, then the list. */
function ListShell(
  props: ListProps & {
    readonly refreshing: boolean;
    readonly onRefresh: () => void;
    readonly filter: string;
    readonly onFilter: (filter: string) => void;
    readonly status?: ReactNode;
    readonly children: ReactNode;
  },
) {
  const gt = useGT();
  return (
    <>
      <header className="flex h-10 shrink-0 items-center gap-1 border-b px-1.5">
        <div className="min-w-0 flex-1">
          <ViewPicker sources={props.sources} view={props.view} onView={props.onView} />
        </div>
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Refresh`}
          disabled={props.refreshing}
          onClick={props.onRefresh}
        >
          <RefreshIcon refreshing={props.refreshing} />
        </Button>
      </header>
      <div className="shrink-0 px-2 pt-2">
        <Input
          size="sm"
          type="search"
          value={props.filter}
          placeholder={gt`Filter…`}
          aria-label={gt`Filter conversations`}
          onChange={(event) => props.onFilter(event.target.value)}
        />
      </div>
      {props.status}
      {props.children}
    </>
  );
}

/** Every source merged: unread first, then recent. Each source fills in as it answers. */
function AllList(props: ListProps) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  const { inbox, loading, failed, refreshing, refresh } = useCommsInbox(
    props.environmentId,
    props.sources,
  );
  useRefreshOnFocus(refresh);
  const empty = inbox.unread.length === 0 && inbox.recent.length === 0;
  return (
    <ListShell
      {...props}
      refreshing={refreshing}
      onRefresh={refresh}
      filter={filter}
      onFilter={setFilter}
      status={
        <>
          {failed.map((feed) => (
            <CommsListNote key={feed.source.id} tone="error">
              <span className="line-clamp-2 break-words">
                {commsSourceLabel(feed.source)}: {feed.error}
              </span>
            </CommsListNote>
          ))}
          {loading.length > 0 && !empty ? (
            <CommsListNote>
              <span className="block truncate">
                {gt`Loading ${{ names: loading.map((feed) => commsSourceLabel(feed.source)).join(", ") }}…`}
              </span>
            </CommsListNote>
          ) : null}
        </>
      }
    >
      {loading.length > 0 && empty ? <CommsListSkeleton /> : null}
      <CommsInboxList
        inbox={inbox}
        sources={props.sources}
        filter={filter}
        selectedKey={
          props.open ? `${props.open.source.id}\n${props.open.conversationId}` : undefined
        }
        pending={loading.length > 0}
        onSelect={(entry) => props.onSelect(entry.source, entry.conversation)}
      />
    </ListShell>
  );
}

/** The list and unread queries of one source; the reading pane reads the same ones. */
function useSourceConversations(environmentId: EnvironmentId, source: CommsSource) {
  const listed = useEnvironmentQuery(
    serverEnvironment.commsConversations({ environmentId, input: { sourceId: source.id } }),
  );
  // The unread scan can take seconds, so the list shows first and counts fill in after.
  const unread = useEnvironmentQuery(
    serverEnvironment.commsConversations({
      environmentId,
      input: { sourceId: source.id, unread: true },
    }),
  );
  return {
    listed,
    unread,
    conversations: withUnreadCounts(
      listed.data?.conversations ?? [],
      unread.data?.conversations ?? [],
    ),
  };
}

function SourceList(props: ListProps & { readonly source: CommsSource }) {
  const [filter, setFilter] = useState("");
  const { listed, unread, conversations } = useSourceConversations(
    props.environmentId,
    props.source,
  );
  const refresh = () => {
    listed.refresh();
    unread.refresh();
  };
  useRefreshOnFocus(refresh);
  return (
    <ListShell
      {...props}
      refreshing={listed.isPending}
      onRefresh={refresh}
      filter={filter}
      onFilter={setFilter}
      status={
        listed.data && unread.data === null ? (
          <CommsListNote>
            <T>Checking for unread messages…</T>
          </CommsListNote>
        ) : unread.data && !unread.data.unreadKnown ? (
          <CommsListNote>
            <T>Unread counts are not available right now.</T>
          </CommsListNote>
        ) : null
      }
    >
      {listed.error ? (
        <CommsListNote tone="error">{listed.error}</CommsListNote>
      ) : listed.data === null ? (
        <CommsListSkeleton />
      ) : (
        <CommsConversationList
          environmentId={props.environmentId}
          sourceId={props.source.id}
          conversations={conversations}
          filter={filter}
          selectedId={
            props.open?.source.id === props.source.id ? props.open.conversationId : undefined
          }
          onSelect={(conversation) => props.onSelect(props.source, conversation)}
        />
      )}
    </ListShell>
  );
}

function ReadingPane(
  props: PanelProps & {
    readonly open: OpenConversation;
    readonly picked: CommsConversation | null;
    readonly onBack: () => void;
    readonly onOpenThread: (threadId: string) => void;
  },
) {
  const gt = useGT();
  const { environmentId, open } = props;
  const { source, threadId } = open;
  const { listed, unread, conversations } = useSourceConversations(environmentId, source);
  const conversation =
    conversations.find((entry) => entry.id === open.conversationId) ?? props.picked ?? undefined;
  const latestQuery = useEnvironmentQuery(
    conversation
      ? serverEnvironment.commsMessages({
          environmentId,
          input: { sourceId: source.id, conversationId: conversation.id },
        })
      : null,
  );
  const threadQuery = useEnvironmentQuery(
    conversation && threadId
      ? serverEnvironment.commsMessages({
          environmentId,
          input: { sourceId: source.id, conversationId: conversation.id, threadId },
        })
      : null,
  );
  const refresh = () => {
    if (conversation) latestQuery.refresh();
    if (threadId) threadQuery.refresh();
  };
  useRefreshOnFocus(refresh);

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
      if (result._tag === "Success") unread.refresh();
    });
  });
  const isUnread = (conversation?.unreadCount ?? 0) > 0;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reading a conversation tells Slack it was read, as the Slack app does.
  useEffect(() => {
    if (!canMarkRead || !isUnread || !conversation || !newestId) return;
    const key = `${conversation.id}:${newestId}`;
    if (markedRef.current === key) return;
    markedRef.current = key;
    markViewedRead(conversation.id, newestId);
  }, [canMarkRead, isUnread, conversation, newestId]);

  const mail = conversation?.kind === "mail-thread";
  // A mail thread reads by its subject; the list names it by sender.
  const title = mail
    ? (latestQuery.data?.messages[0]?.subject ?? conversation?.preview ?? conversation?.name ?? "")
    : (conversation?.name ?? "");
  const handoffBlock = (messages: ReadonlyArray<CommsMessage>) =>
    formatCommsHandoff({
      sourceKind: source.kind,
      sourceName: source.name,
      conversationName: title,
      inThread: threadId !== undefined,
      messages,
    });
  const addToComposer = (messages: ReadonlyArray<CommsMessage>) => {
    const drafts = useComposerDraftStore.getState();
    const prompt = drafts.getComposerDraft(props.composerDraftTarget)?.prompt ?? "";
    drafts.setPrompt(props.composerDraftTarget, appendToPrompt(prompt, handoffBlock(messages)));
    toastManager.add({ type: "success", title: gt`Added to composer. Review and send.` });
  };
  const handleNewThread = useNewThreadHandler();
  const startThread = (messages: ReadonlyArray<CommsMessage>) => {
    if (!props.projectId) {
      toastManager.add({ type: "error", title: gt`Open a project thread to start a new one.` });
      return;
    }
    // Drafted, not sent: the user reviews the message before an agent spends a turn on it.
    void handleNewThread(scopeProjectRef(environmentId, props.projectId), {
      prompt: `${handoffBlock(messages)}\n`,
    });
  };
  const refreshing = latestQuery.isPending || threadQuery.isPending;

  return (
    <>
      <header className="flex h-10 shrink-0 items-center gap-1.5 border-b px-1.5">
        <span className={threadId ? "flex" : "flex @xl/comms:hidden"}>
          <Button size="icon-xs" variant="ghost" aria-label={gt`Back`} onClick={props.onBack}>
            <ArrowLeftIcon />
          </Button>
        </span>
        {conversation ? (
          <ConversationKindIcon
            kind={conversation.kind}
            className="ms-1 size-3.5 shrink-0 text-muted-foreground"
          />
        ) : null}
        <h2 className="min-w-0 truncate text-xs font-semibold">
          {conversation
            ? threadId
              ? gt`Thread in ${{ name: conversation.name }}`
              : title || gt`(no subject)`
            : null}
        </h2>
        <span className="hidden min-w-0 flex-1 truncate text-2xs text-muted-foreground @lg/comms:block">
          {commsSourceLabel(source)}
        </span>
        <span className="flex-1 @lg/comms:hidden" />
        <Button
          size="icon-xs"
          variant="ghost"
          aria-label={gt`Refresh`}
          disabled={refreshing || !conversation}
          onClick={refresh}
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
            threadId={threadId}
            onAddToComposer={addToComposer}
            onNewThread={startThread}
            onOpenThread={(message) => props.onOpenThread(message.id)}
          />
          <CommsReplyBox
            key={`${conversation.id}:${threadId ?? ""}`}
            environmentId={environmentId}
            sourceId={source.id}
            mail={mail}
            conversationId={conversation.id}
            threadId={threadId}
            placeholder={
              mail
                ? gt`Reply to ${{ name: conversation.name }}…`
                : threadId
                  ? gt`Reply in thread…`
                  : gt`Message ${{ name: conversation.name }}`
            }
            onSent={() => {
              refresh();
              listed.refresh();
            }}
          />
        </>
      ) : listed.data === null && !listed.error ? (
        <div className="flex flex-1 items-center justify-center">
          <Spinner />
        </div>
      ) : (
        <Empty size="compact">
          <EmptyHeader>
            <EmptyTitle>
              <T>Conversation not found</T>
            </EmptyTitle>
            <EmptyDescription>
              {listed.error ?? <T>It is no longer in this inbox. Pick another from the list.</T>}
            </EmptyDescription>
          </EmptyHeader>
        </Empty>
      )}
    </>
  );
}
