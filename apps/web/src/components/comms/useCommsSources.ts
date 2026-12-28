import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

const NO_ENVIRONMENT = Atom.make<string | null | undefined>(null);

/** The environment's Comms sources. A server without Comms answers with an error: no sources. */
export function useCommsSources(environmentId: EnvironmentId | null) {
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.commsSources({ environmentId, input: {} }),
  );
  return { ...query, sources: query.data?.sources ?? [] };
}

/**
 * The UP Comms origin this environment's settings point at: null when none is set, and
 * undefined while settings load.
 */
export function useUpCommsSetup(environmentId: EnvironmentId | null): string | null | undefined {
  return useAtomValue(
    environmentId === null ? NO_ENVIRONMENT : serverEnvironment.upCommsSetupAtom(environmentId),
  );
}

/** Whether the Comms tab has something to show: UP Comms, or a source of its own. */
export function useCommsAvailable(environmentId: EnvironmentId | null): boolean {
  const embedded = typeof useUpCommsSetup(environmentId) === "string";
  const { sources } = useCommsSources(embedded ? null : environmentId);
  return embedded || sources.length > 0;
}
