import { LegendList } from "@legendapp/list/react";
import { T, useGT } from "gt-react";

import type { CommsSource } from "@t3tools/contracts/comms";

import { type CommsInbox, type CommsInboxEntry, commsSourceHints } from "./commsInbox";
import {
  CommsListHeading,
  CommsListNote,
  ConversationRow,
  matchesCommsFilter,
} from "./CommsConversationList";

type Row =
  | { readonly type: "header"; readonly key: string; readonly title: string }
  | { readonly type: "entry"; readonly entry: CommsInboxEntry };

const entryKey = (entry: CommsInboxEntry) => `${entry.source.id}\n${entry.conversation.id}`;
const rowKey = (row: Row) => (row.type === "header" ? `header:${row.key}` : entryKey(row.entry));

/** The All view's list: Unread, then Recent, each row naming its account. */
export function CommsInboxList(props: {
  readonly inbox: CommsInbox;
  readonly sources: ReadonlyArray<CommsSource>;
  readonly filter: string;
  /** `<sourceId>\n<conversationId>` of the open conversation. */
  readonly selectedKey: string | undefined;
  /** Some sources have not answered yet, so an empty list is not final. */
  readonly pending: boolean;
  readonly onSelect: (entry: CommsInboxEntry) => void;
}) {
  const gt = useGT();
  const hints = commsSourceHints(props.sources);
  const query = props.filter.trim().toLowerCase();
  const shown = (entries: ReadonlyArray<CommsInboxEntry>) =>
    query ? entries.filter((entry) => matchesCommsFilter(entry.conversation, query)) : entries;
  const sections = [
    { key: "unread", title: gt`Unread`, entries: shown(props.inbox.unread) },
    {
      key: "recent",
      title: gt({ context: "list section of recently active conversations" })`Recent`,
      entries: shown(props.inbox.recent),
    },
  ];
  const rows = sections.flatMap((section): Array<Row> =>
    section.entries.length === 0
      ? []
      : [
          { type: "header", key: section.key, title: section.title },
          ...section.entries.map((entry): Row => ({ type: "entry", entry })),
        ],
  );
  if (rows.length === 0) {
    if (props.pending) return null;
    return (
      <CommsListNote>{query ? <T>No conversations match.</T> : <T>Nothing new.</T>}</CommsListNote>
    );
  }
  return (
    <nav aria-label={gt`Conversations`} className="flex min-h-0 flex-1 flex-col">
      <LegendList<Row>
        data={rows}
        keyExtractor={rowKey}
        extraData={props.selectedKey}
        estimatedItemSize={44}
        drawDistance={300}
        className="min-h-0 flex-1 overscroll-contain px-1.5 pb-2"
        renderItem={({ item }) =>
          item.type === "header" ? (
            <CommsListHeading>{item.title}</CommsListHeading>
          ) : (
            <ConversationRow
              conversation={item.entry.conversation}
              selected={entryKey(item.entry) === props.selectedKey}
              hint={props.sources.length > 1 ? hints.get(item.entry.source.id) : undefined}
              onSelect={() => props.onSelect(item.entry)}
            />
          )
        }
      />
    </nav>
  );
}
