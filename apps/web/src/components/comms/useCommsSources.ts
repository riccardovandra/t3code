import type { EnvironmentId } from "@t3tools/contracts";

import { useEnvironmentQuery } from "../../state/query";
import { serverEnvironment } from "../../state/server";

/** The environment's Comms sources. A server without Comms answers with an error: no sources. */
export function useCommsSources(environmentId: EnvironmentId | null) {
  const query = useEnvironmentQuery(
    environmentId === null ? null : serverEnvironment.commsSources({ environmentId, input: {} }),
  );
  return { ...query, sources: query.data?.sources ?? [] };
}
