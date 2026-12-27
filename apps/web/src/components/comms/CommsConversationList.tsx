import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CommsConversation, CommsSourceId } from "@t3tools/contracts/comms";
import { LegendList } from "@legendapp/list/react";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { T, useGT, useMessages } from "gt-react";
import { AtSignIcon, HashIcon, MailIcon, UsersIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { formatCompactRelativeTime } from "@t3tools/client-runtime/relative-time";
import { Badge } from "../ui/badge";
import { Skeleton } from "../ui/skeleton";

type Row =
  | { readonly type: "header"; readonly key: string; readonly title: string }
  | { readonly type: "conversation"; readonly conversation: CommsConversation };

const byLatest = (a: CommsConversation, b: CommsConversation) =>
  (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "");

export const matchesCommsFilter = (conversation: CommsConversation, query: string) =>
  [conversation.name, conversation.preview].some((text) => text?.toLowerCase().includes(query));

/** Unread first, then channels, direct and group messages, and mail, as one flat list of rows. */
function conversationRows(
  conversations: ReadonlyArray<CommsConversation>,
  filter: string,
  titles: { unread: string; channels: string; direct: string; inbox: string },
): Array<Row> {
  const query = filter.trim().toLowerCase();
  const shown = query
    ? conversations.filter((conversation) => matchesCommsFilter(conversation, query))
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

/** One source's conversations, filtered by the panel's filter field. */
export function CommsConversationList(props: {
  readonly environmentId: EnvironmentId;
  readonly sourceId: CommsSourceId;
  readonly conversations: ReadonlyArray<CommsConversation>;
  readonly filter: string;
  readonly selectedId: string | undefined;
  readonly onSelect: (conversation: CommsConversation) => void;
}) {
  const gt = useGT();
  // The first page of a large workspace leaves channels out; the source searches the rest by name.
  const [searchTerm] = useDebouncedValue(props.filter.trim(), { wait: 350 });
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
  const rows = conversationRows([...props.conversations, ...found], props.filter, {
    unread: gt`Unread`,
    channels: gt`Channels`,
    direct: gt`Direct messages`,
    inbox: gt`Inbox`,
  });
  if (rows.length === 0) {
    return (
      <CommsListNote>
        {search.isPending ? <T>Searching…</T> : <T>No conversations match.</T>}
      </CommsListNote>
    );
  }
  return (
    <nav aria-label={gt`Conversations`} className="flex min-h-0 flex-1 flex-col">
      {/* Large workspaces list about a thousand channels; only the rows in view are mounted. */}
      <LegendList<Row>
        data={rows}
        keyExtractor={rowKey}
        extraData={props.selectedId}
        estimatedItemSize={44}
        drawDistance={300}
        className="min-h-0 flex-1 overscroll-contain px-1.5 pb-2"
        renderItem={({ item }) =>
          item.type === "header" ? (
            <CommsListHeading>{item.title}</CommsListHeading>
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
  );
}

export function CommsListHeading(props: { readonly children: React.ReactNode }) {
  return (
    <h3 className="px-2 pt-3 pb-1 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
      {props.children}
    </h3>
  );
}

export function CommsListNote(props: {
  readonly children: React.ReactNode;
  readonly tone?: "muted" | "error";
}) {
  return (
    <p
      className={cn(
        "px-3.5 py-2 text-xs",
        props.tone === "error" ? "text-destructive" : "text-muted-foreground",
      )}
    >
      {props.children}
    </p>
  );
}

/** Placeholder rows while a source answers, in the shape of the rows that replace them. */
export function CommsListSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-1 px-3.5 pt-3">
      {[72, 56, 64, 48, 60].map((width) => (
        <div key={width} className="flex items-start gap-2 py-1.5">
          <Skeleton className="size-3.5 shrink-0" />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3" style={{ width: `${width}%` }} />
            <Skeleton className="h-2.5 w-11/12" />
          </div>
        </div>
      ))}
    </div>
  );
}

export function ConversationKindIcon(props: {
  readonly kind: CommsConversation["kind"];
  readonly className?: string;
}) {
  const Icon = {
    channel: HashIcon,
    dm: AtSignIcon,
    group: UsersIcon,
    "mail-thread": MailIcon,
  }[props.kind];
  return <Icon aria-hidden className={props.className} />;
}

export function ConversationRow(props: {
  readonly conversation: CommsConversation;
  readonly selected: boolean;
  readonly onSelect: (conversation: CommsConversation) => void;
  /** Which account the row is in, for merged lists across several sources. */
  readonly hint?: string | undefined;
}) {
  const gt = useGT();
  const messages = useMessages();
  const { conversation } = props;
  const unread = conversation.unreadCount > 0;
  const time = conversation.lastActivity
    ? formatCompactRelativeTime(conversation.lastActivity, messages)
    : null;
  return (
    <button
      type="button"
      aria-current={props.selected ? "true" : undefined}
      onClick={() => props.onSelect(conversation)}
      className={cn(
        "flex w-full min-w-0 items-start gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accent/60",
        props.selected && "bg-accent text-accent-foreground hover:bg-accent",
      )}
    >
      <ConversationKindIcon
        kind={conversation.kind}
        className={cn(
          "mt-0.5 size-3.5 shrink-0",
          unread ? "text-foreground" : "text-muted-foreground",
        )}
      />
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-baseline gap-2">
          <span
            className={cn(
              "min-w-0 flex-1 truncate text-xs",
              unread ? "font-semibold text-foreground" : "text-foreground/85",
            )}
          >
            {conversation.name}
          </span>
          {time ? (
            <time
              dateTime={conversation.lastActivity ?? undefined}
              className={cn(
                "shrink-0 text-3xs tabular-nums",
                unread ? "text-foreground" : "text-muted-foreground",
              )}
            >
              {time}
            </time>
          ) : null}
        </span>
        {props.hint || conversation.preview || unread ? (
          <span className="flex min-w-0 items-center gap-2">
            <span className="min-w-0 flex-1 truncate text-2xs text-muted-foreground">
              {props.hint ? <span className="text-foreground/70">{props.hint}</span> : null}
              {props.hint && conversation.preview ? " · " : null}
              {conversation.preview}
            </span>
            {unread ? (
              <Badge
                size="sm"
                variant="info"
                aria-label={gt`${{ count: conversation.unreadCount }} unread`}
              >
                {conversation.unreadCount}
              </Badge>
            ) : null}
          </span>
        ) : null}
      </span>
    </button>
  );
}
