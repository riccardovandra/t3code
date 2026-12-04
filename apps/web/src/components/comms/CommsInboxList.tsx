import { LegendList } from "@legendapp/list/react";
import { T, useGT } from "gt-react";

import type { CommsSource } from "@t3tools/contracts";

import { type CommsInbox, type CommsInboxEntry, commsSourceHints } from "./commsInbox";
import { ConversationRow } from "./CommsConversationList";

type Row =
  | { readonly type: "header"; readonly key: string; readonly title: string }
  | { readonly type: "entry"; readonly entry: CommsInboxEntry };

const rowKey = (row: Row) =>
  row.type === "header"
    ? `header:${row.key}`
    : `${row.entry.source.id}\n${row.entry.conversation.id}`;

/** The All view's list: Unread, then Recent, each row marked with its source kind. */
export function CommsInboxList(props: {
  readonly inbox: CommsInbox;
  readonly sources: ReadonlyArray<CommsSource>;
  /** Some sources have not answered yet, so an empty list is not final. */
  readonly pending: boolean;
  readonly onSelect: (entry: CommsInboxEntry) => void;
}) {
  const gt = useGT();
  const hints = commsSourceHints(props.sources);
  const sections = [
    { key: "unread", title: gt("Unread"), entries: props.inbox.unread },
    {
      key: "recent",
      title: gt("Recent", { $context: "list section of recently active conversations" }),
      entries: props.inbox.recent,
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
  const tags = {
    slack: { label: "S", title: gt("Slack"), variant: "info" },
    gmail: { label: "M", title: gt("Mail"), variant: "success" },
  } as const;
  if (rows.length === 0) {
    return props.pending ? null : (
      <p className="px-3 py-2 text-xs text-muted-foreground">
        <T>Nothing new.</T>
      </p>
    );
  }
  return (
    <nav aria-label={gt("Conversations")} className="flex min-h-0 flex-1 flex-col">
      <LegendList<Row>
        data={rows}
        keyExtractor={rowKey}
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
              conversation={item.entry.conversation}
              selected={false}
              tag={tags[item.entry.source.kind]}
              hint={hints.get(item.entry.source.id)}
              onSelect={() => props.onSelect(item.entry)}
            />
          )
        }
      />
    </nav>
  );
}
