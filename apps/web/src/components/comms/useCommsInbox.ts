import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { CommsSource } from "@t3tools/contracts/comms";
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useMessages } from "gt-react";
import { useContext } from "react";

import { formatEnvironmentQueryError } from "../../state/query";
import { serverEnvironment } from "../../state/server";
import { type CommsInboxFeed, mergeCommsInbox } from "./commsInbox";

const feedAtoms = (environmentId: EnvironmentId, sourceId: CommsSource["id"]) => ({
  listed: serverEnvironment.commsConversations({ environmentId, input: { sourceId } }),
  unread: serverEnvironment.commsConversations({
    environmentId,
    input: { sourceId, unread: true },
  }),
});

type InboxKey = readonly [environmentId: EnvironmentId, sourceIds: ReadonlyArray<string>];

/**
 * Each source's own list and unread queries, read side by side. A source that is
 * slow or failing leaves only its own rows out; the rest show as they arrive.
 */
const inboxAtom = Atom.family((key: string) => {
  const [environmentId, sourceIds] = JSON.parse(key) as InboxKey;
  return Atom.make((get) =>
    sourceIds.map((sourceId) => {
      const atoms = feedAtoms(environmentId, sourceId);
      return { listed: get(atoms.listed), unread: get(atoms.unread) };
    }),
  ).pipe(Atom.withLabel(`comms-inbox:${key}`));
});

export function useCommsInbox(environmentId: EnvironmentId, sources: ReadonlyArray<CommsSource>) {
  const registry = useContext(RegistryContext);
  const resolve = useMessages();
  const key = JSON.stringify([environmentId, sources.map((source) => source.id)] as InboxKey);
  const states = useAtomValue(inboxAtom(key));
  const feeds = sources.map((source, index): CommsInboxFeed & { error: string | null } => {
    const state = states[index]!;
    const listed = AsyncResult.getOrElse(state.listed, () => null);
    const unread = AsyncResult.getOrElse(state.unread, () => null);
    return {
      source,
      listed: listed?.conversations ?? null,
      unread: unread?.conversations ?? null,
      error:
        state.listed._tag === "Failure"
          ? formatEnvironmentQueryError(state.listed.cause, resolve)
          : null,
    };
  });
  const refresh = () => {
    for (const source of sources) {
      const atoms = feedAtoms(environmentId, source.id);
      registry.refresh(atoms.listed);
      registry.refresh(atoms.unread);
    }
  };
  return {
    inbox: mergeCommsInbox(feeds),
    loading: feeds.filter((feed) => feed.listed === null && feed.error === null),
    failed: feeds.filter((feed) => feed.error !== null),
    refreshing: states.some((state) => state.listed.waiting),
    refresh,
  };
}
