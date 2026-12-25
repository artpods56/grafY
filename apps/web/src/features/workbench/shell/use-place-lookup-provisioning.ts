"use client";

/**
 * Adds the place lookup Graph Review asks for (ADR 0032) — GeoNames or the
 * SGKP dictionary — as a frame on the Project canvas.
 *
 * The Graph rides `create_graph` and `add_node` in one room batch, so every
 * open tab sees it. A GeoNames Graph then has its API key bound; that waits
 * for the command to commit, because the server addresses a node's credential
 * slot by Project and node and neither exists before then. SGKP needs no key,
 * so its Graph is done once added.
 */

import * as React from "react";
import { useSWRConfig } from "swr";

import { setSharedBinding, type CanvasGraph, type NodeSpec } from "@/lib/api";
import { getProjectNodeSecrets } from "@/lib/api/projects";
import { ApiError } from "@/lib/api/client";

import {
  geoNamesLookupCommands,
  GEONAMES_USERNAME_SECRET,
  nextPlaceLookupGraphName,
  sgkpLookupCommands,
} from "../authoring/place-lookup-graph";
import { createUuid } from "../authoring/uuid";
import type { RoomProjectCommand } from "../collaboration/protocol";
import type { ProjectRoomSubmitResult } from "../collaboration/useProjectRoomSession";
import type { PlaceLookupProvisionOptions } from "./stage/DecisionQueueBridge";

interface BindAddress {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly nodeId: string;
}

/**
 * Binds the lookup's username slot to `credentialId`, or to the deployment's
 * own account when none is chosen and the deployment has one. A head that
 * moved under the write is read again once.
 */
export async function bindPlaceLookupAccount(
  address: BindAddress,
  credentialId: string | null,
): Promise<void> {
  const name = GEONAMES_USERNAME_SECRET;
  const write = async () => {
    const listing = await getProjectNodeSecrets(
      address.workspaceId,
      address.projectId,
    );
    const slot = listing.secrets.find(
      (secret) => secret.node_id === address.nodeId && secret.name === name,
    );
    if (listing.project_id !== address.projectId || !slot)
      throw new Error("The GeoNames API key slot is unavailable.");
    if (slot.configured) return;
    if (credentialId === null && !slot.deployment_default_available) return;
    await setSharedBinding(
      { ...address, name },
      credentialId === null
        ? {
            mode: "deployment_default",
            expected_head_sequence: listing.head_sequence,
          }
        : {
            mode: "credential",
            credential_id: credentialId,
            expected_head_sequence: listing.head_sequence,
          },
    );
  };
  try {
    await write();
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 409) throw error;
    await write();
  }
}

export interface UsePlaceLookupProvisioningInput {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphs: readonly CanvasGraph[];
  readonly geonamesSpec: NodeSpec | null;
  /** The installed `gis.sgkp.lookup@1`, for its config defaults. */
  readonly sgkpSpec?: NodeSpec | null;
  readonly commitProjectBatch: (
    commands: readonly RoomProjectCommand[],
  ) => Promise<ProjectRoomSubmitResult>;
  readonly refreshSavedGraphs: () => void;
  readonly refreshSecretStatuses?: () => Promise<unknown>;
  /** The Graph exists but its account could not be bound. */
  readonly onBindingFailed: (message: string) => void;
}

export function usePlaceLookupProvisioning({
  workspaceId,
  projectId,
  graphs,
  geonamesSpec,
  sgkpSpec = null,
  commitProjectBatch,
  refreshSavedGraphs,
  refreshSecretStatuses,
  onBindingFailed,
}: UsePlaceLookupProvisioningInput) {
  const { mutate } = useSWRConfig();
  const graphsRef = React.useRef(graphs);
  React.useLayoutEffect(() => {
    graphsRef.current = graphs;
  }, [graphs]);
  return React.useCallback(
    async (options: PlaceLookupProvisionOptions) => {
      if (!projectId)
        throw new Error("Save the Project before adding a lookup.");
      const graphId = createUuid();
      const nodeId = createUuid();
      const commands =
        options.provider === "sgkp"
          ? sgkpLookupCommands({
              graphId,
              nodeId,
              name:
                options.name ??
                nextPlaceLookupGraphName(graphsRef.current, "SGKP lookup"),
              spec: sgkpSpec,
              scope: options.scope,
              matchMode: options.matchMode,
              radiusKm: options.radiusKm,
              includeUnlocalized: true,
            })
          : geoNamesLookupCommands({
              graphId,
              nodeId,
              name: options.name ?? nextPlaceLookupGraphName(graphsRef.current),
              spec: geonamesSpec,
              radiusKm: options.radiusKm,
            });
      const result = await commitProjectBatch(commands);
      if (!result.accepted)
        throw new Error("The lookup Graph could not be added.");
      refreshSavedGraphs();
      if (options.provider === "sgkp") return { graphId, nodeId };
      // A failed binding leaves a Graph worth keeping: its pane says the
      // API key is missing and offers to add one. Throwing here would only
      // invite a second Graph on retry.
      try {
        await bindPlaceLookupAccount(
          { workspaceId, projectId, nodeId },
          options.credentialId,
        );
      } catch (error) {
        onBindingFailed(
          error instanceof Error
            ? `The lookup Graph was added, but its GeoNames API key could not be set: ${error.message}`
            : "The lookup Graph was added, but its GeoNames API key could not be set.",
        );
      }
      await mutate(
        (key) => Array.isArray(key) && key[0] === "live-tool-credentials",
      );
      await refreshSecretStatuses?.();
      return { graphId, nodeId };
    },
    [
      commitProjectBatch,
      geonamesSpec,
      mutate,
      onBindingFailed,
      projectId,
      refreshSavedGraphs,
      refreshSecretStatuses,
      sgkpSpec,
      workspaceId,
    ],
  );
}
