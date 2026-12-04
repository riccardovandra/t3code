import type { CommsConversation, CommsSourceId, EnvironmentId } from "@t3tools/contracts";
import { LegendList } from "@legendapp/list/react";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";

type Row =
  | { readonly type: "header"; readonly key: string; readonly title: string }
  | { readonly type: "conversation"; readonly conversation: CommsConversation };

const byLatest = (a: CommsConversation, b: CommsConversation) =>
  (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "");

/** Unread first, then channels, direct and group messages, and mail, as one flat list of rows. */
function conversationRows(
  conversations: ReadonlyArray<CommsConversation>,
  filter: string,
  titles: { unread: string; channels: string; direct: string; inbox: string },
): Array<Row> {
  const query = filter.trim().toLowerCase();
  const shown = query
    ? conversations.filter((conversation) =>
        [conversation.name, conversation.kind === "mail-thread" ? conversation.preview : null].some(
          (text) => text?.toLowerCase().includes(query),
        ),
      )
    : conversations;
  const read = shown.filter((conversation) => conversation.unreadCount === 0);
  const sections = [
    {
      key: "unread",
      title: titles.unread,
      conversations: shown
        .filter((conversation) => conversation.unreadCount > 0)
        .toSorted(byLatest),
    },
    {
      key: "channels",
      title: titles.channels,
      conversations: read.filter((conversation) => conversation.kind === "channel"),
    },
    {
      key: "direct",
      title: titles.direct,
      conversations: read.filter(
        (conversation) => conversation.kind === "dm" || conversation.kind === "group",
      ),
    },
    {
      key: "inbox",
      title: titles.inbox,
      conversations: read.filter((conversation) => conversation.kind === "mail-thread"),
    },
  ];
  return sections.flatMap((section): Array<Row> =>
    section.conversations.length === 0
      ? []
      : [
          { type: "header", key: section.key, title: section.title },
          ...section.conversations.map((conversation): Row => ({
            type: "conversation",
            conversation,
          })),
        ],
  );
}

const rowKey = (row: Row) => (row.type === "header" ? `header:${row.key}` : row.conversation.id);

export function CommsConversationList(props: {
  readonly environmentId: EnvironmentId;
  readonly sourceId: CommsSourceId;
  readonly conversations: ReadonlyArray<CommsConversation>;
  readonly unreadState: "checking" | "known" | "unknown";
  readonly selectedId: string | undefined;
  readonly onSelect: (conversation: CommsConversation) => void;
}) {
  const gt = useGT();
  const [filter, setFilter] = useState("");
  // The first page of a large workspace leaves channels out; the source searches the rest by name.
  const [searchTerm] = useDebouncedValue(filter.trim(), { wait: 350 });
  const search = useEnvironmentQuery(
    searchTerm.length >= 2
      ? serverEnvironment.commsConversations({
          environmentId: props.environmentId,
          input: { sourceId: props.sourceId, query: searchTerm },
        })
      : null,
  );
  const known = new Set(props.conversations.map((conversation) => conversation.id));
  const found = (search.data?.conversations ?? []).filter(
    (conversation) => !known.has(conversation.id),
  );
  const rows = conversationRows([...props.conversations, ...found], filter, {
    unread: gt("Unread"),
    channels: gt("Channels"),
    direct: gt("Direct messages"),
    inbox: gt("Inbox"),
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="px-2 pb-1.5">
        <Input
          size="sm"
          type="search"
          value={filter}
          placeholder={gt("Filter…")}
          aria-label={gt("Filter conversations")}
          onChange={(event) => setFilter(event.target.value)}
        />
      </div>
      {props.unreadState === "unknown" ? (
        <p className="px-3 pb-1 text-2xs text-muted-foreground">
          <T>Unread counts are not available for this workspace right now.</T>
        </p>
      ) : props.unreadState === "checking" ? (
        <p className="px-3 pb-1 text-2xs text-muted-foreground">
          <T>Checking for unread messages…</T>
        </p>
      ) : null}
      {rows.length === 0 ? (
        <p className="px-3 py-2 text-xs text-muted-foreground">
          {search.isPending ? <T>Searching…</T> : <T>No conversations match.</T>}
        </p>
      ) : null}
      <nav aria-label={gt("Conversations")} className="flex min-h-0 flex-1 flex-col">
        {/* Large workspaces list about a thousand channels; only the rows in view are mounted. */}
        <LegendList<Row>
          data={rows}
          keyExtractor={rowKey}
          extraData={props.selectedId}
          estimatedItemSize={30}
          drawDistance={300}
          className="min-h-0 flex-1 overscroll-contain pb-2"
          renderItem={({ item }) =>
            item.type === "header" ? (
              <h3 className="px-3 pt-2 pb-1 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
                {item.title}
              </h3>
            ) : (
              <ConversationRow
                conversation={item.conversation}
                selected={item.conversation.id === props.selectedId}
                onSelect={props.onSelect}
              />
            )
          }
        />
      </nav>
    </div>
  );
}

export function ConversationRow(props: {
  readonly conversation: CommsConversation;
  readonly selected: boolean;
  readonly onSelect: (conversation: CommsConversation) => void;
  /** A short source mark for merged lists: S for Slack, M for mail. */
  readonly tag?: {
    readonly label: string;
    readonly title: string;
    readonly variant: "info" | "success";
  };
  /** Which account the row is in, for merged lists across several sources. */
  readonly hint?: string | undefined;
}) {
  const { conversation } = props;
  const unread = conversation.unreadCount > 0;
  return (
    <button
      type="button"
      aria-current={props.selected ? "true" : undefined}
      onClick={() => props.onSelect(conversation)}
      className={cn(
        "flex w-full min-w-0 flex-col gap-0.5 border-l-2 border-transparent px-3 py-1.5 text-left text-xs hover:bg-accent/60",
        props.selected && "border-primary bg-accent text-accent-foreground",
        unread ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <span className="flex min-w-0 items-center justify-between gap-2">
        <span className="flex min-w-0 items-center gap-1.5">
          {props.tag ? (
            <Badge
              size="sm"
              variant={props.tag.variant}
              title={props.tag.title}
              aria-label={props.tag.title}
            >
              {props.tag.label}
            </Badge>
          ) : null}
          <span className={cn("truncate", unread && "font-semibold")}>{conversation.name}</span>
        </span>
        {unread ? <Badge size="sm">{conversation.unreadCount}</Badge> : null}
      </span>
      {props.hint || conversation.preview ? (
        <span className="truncate text-2xs text-muted-foreground">
          {props.hint ? <span className="font-medium">{props.hint}</span> : null}
          {props.hint && conversation.preview ? " · " : null}
          {conversation.preview}
        </span>
      ) : null}
    </button>
  );
}
