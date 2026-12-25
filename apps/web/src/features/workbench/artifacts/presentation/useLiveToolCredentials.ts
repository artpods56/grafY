"use client";

import * as React from "react";
import type { Credential } from "@/lib/api";
import type { ToolSecretStatuses } from "./types";

/**
 * What a live tool needs to know of its credentials. The canvas already lists
 * every step's slots, so nothing is read here; the revision moves when a
 * credential itself changes, which the slots alone do not show.
 */
export function useLiveToolCredentials({
  credentials,
  nodeSecretStatuses,
}: {
  credentials: readonly Credential[];
  nodeSecretStatuses: ToolSecretStatuses;
}): {
  readonly secretStatuses: ToolSecretStatuses;
  readonly secretStatusesRevision: string;
} {
  const revision = JSON.stringify(
    credentials.map((c) => [c.id, c.updated_at, c.usable]),
  );
  return React.useMemo(
    () => ({
      secretStatuses: nodeSecretStatuses,
      secretStatusesRevision: revision,
    }),
    [nodeSecretStatuses, revision],
  );
}
