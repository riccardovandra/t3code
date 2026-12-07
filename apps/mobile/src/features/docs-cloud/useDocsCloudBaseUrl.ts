import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { serverEnvironment } from "../../state/server";

const NO_ENVIRONMENT = Atom.make<string | null | undefined>(null);

/** The UP Docs origin this environment's settings point at, or null when it is not set up. */
export function useDocsCloudBaseUrl(environmentId: EnvironmentId | null): string | null {
  return (
    useAtomValue(
      environmentId === null ? NO_ENVIRONMENT : serverEnvironment.docsCloudSetupAtom(environmentId),
    ) ?? null
  );
}
