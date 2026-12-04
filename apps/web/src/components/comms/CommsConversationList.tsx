import type { CommsConversation, EnvironmentId, McpServerId } from "@t3tools/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { Badge } from "../ui/badge";
import { Input } from "../ui/input";

interface Section {
  readonly key: string;
  readonly title: string;
  readonly conversations: ReadonlyArray<CommsConversation>;
}

const byLatest = (a: CommsConversation, b: CommsConversation) =>
  (b.lastActivity ?? "").localeCompare(a.lastActivity ?? "");

function groupConversations(
  conversations: ReadonlyArray<CommsConversation>,
  filter: string,
  titles: { unread: string; channels: string; direct: string },
): Array<Section> {
  const query = filter.trim().toLowerCase();
  const shown = query
    ? conversations.filter((conversation) => conversation.name.toLowerCase().includes(query))
    : conversations;
  const unread = shown.filter((conversation) => conversation.unreadCount > 0).toSorted(byLatest);
  const read = shown.filter((conversation) => conversation.unreadCount === 0);
  const sections: Array<Section> = [
    { key: "unread", title: titles.unread, conversations: unread },
    {
      key: "channels",
      title: titles.channels,
      conversations: read.filter((conversation) => conversation.kind === "channel"),
    },
    {
      key: "direct",
      title: titles.direct,
      conversations: read.filter((conversation) => conversation.kind !== "channel"),
    },
  ];
  return sections.filter((section) => section.conversations.length > 0);
}

export function CommsConversationList(props: {
  readonly environmentId: EnvironmentId;
  readonly sourceId: McpServerId;
  readonly conversations: ReadonlyArray<CommsConversation>;
  readonly unreadKnown: boolean;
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
  const sections = groupConversations([...props.conversations, ...found], filter, {
    unread: gt("Unread"),
    channels: gt("Channels"),
    direct: gt("Direct messages"),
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
      {!props.unreadKnown ? (
        <p className="px-3 pb-1 text-2xs text-muted-foreground">
          <T>Unread counts are not available for this workspace right now.</T>
        </p>
      ) : null}
      <nav aria-label={gt("Conversations")} className="min-h-0 flex-1 overflow-y-auto pb-2">
        {sections.length === 0 ? (
          <p className="px-3 py-2 text-xs text-muted-foreground">
            {search.isPending ? <T>Searching…</T> : <T>No conversations match.</T>}
          </p>
        ) : null}
        {sections.map((section) => (
          <section key={section.key} aria-label={section.title}>
            <h3 className="px-3 pt-2 pb-1 text-3xs font-medium tracking-wide text-muted-foreground uppercase">
              {section.title}
            </h3>
            <ul>
              {section.conversations.map((conversation) => {
                const selected = conversation.id === props.selectedId;
                const unread = conversation.unreadCount > 0;
                return (
                  <li key={conversation.id}>
                    <button
                      type="button"
                      aria-current={selected ? "true" : undefined}
                      onClick={() => props.onSelect(conversation)}
                      className={cn(
                        "flex w-full min-w-0 flex-col gap-0.5 border-l-2 border-transparent px-3 py-1.5 text-left text-xs hover:bg-accent/60",
                        selected && "border-primary bg-accent text-accent-foreground",
                        unread ? "text-foreground" : "text-muted-foreground",
                      )}
                    >
                      <span className="flex min-w-0 items-center justify-between gap-2">
                        <span className={cn("truncate", unread && "font-semibold")}>
                          {conversation.name}
                        </span>
                        {unread ? <Badge size="sm">{conversation.unreadCount}</Badge> : null}
                      </span>
                      {conversation.preview ? (
                        <span className="truncate text-2xs text-muted-foreground">
                          {conversation.preview}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </nav>
    </div>
  );
}
