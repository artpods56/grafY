"use client";

/**
 * Adds the GeoNames lookup Graph Review asks for (ADR 0032) beside the Graph
 * under review, without opening it, and binds its account.
 *
 * The Graph rides one `add_graph` room command, so every open tab sees it and
 * the open Graph keeps its document and its run state. The account binding
 * waits for that command to commit: the server addresses a node's credential
 * slot by Graph and node, and neither exists before then.
 */

import * as React from "react";
import { useSWRConfig } from "swr";

import {
  getProjectNodeSecrets,
  setSharedBinding,
  type GraphDefinition,
  type NodeSpec,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";

import {
  buildGeoNamesToolGraphDocument,
  GEONAMES_USERNAME_SECRET,
  nextPlaceLookupGraphName,
  PLACE_LOOKUP_NODE_IDS,
} from "../authoring/place-lookup-graph";
import { createUuid } from "../authoring/uuid";
import type { RoomProjectCommand } from "../collaboration/protocol";
import type { PlaceLookupProvisionOptions } from "./stage/DecisionQueueBridge";

interface BindAddress {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly graphId: string;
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
      address.graphId,
    );
    const slot = listing.secrets.find(
      (secret) => secret.node_id === address.nodeId && secret.name === name,
    );
    if (
      listing.project_id !== address.projectId ||
      listing.graph_id !== address.graphId ||
      !slot
    )
      throw new Error("The GeoNames account slot is unavailable.");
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
  readonly graphs: readonly GraphDefinition[];
  readonly geonamesSpec: NodeSpec | null;
  readonly submitRoomBatch: (
    commands: readonly RoomProjectCommand[],
  ) => Promise<unknown>;
  readonly refreshSavedGraphs: () => void;
  /** The Graph exists but its account could not be bound. */
  readonly onBindingFailed: (message: string) => void;
}

export function usePlaceLookupProvisioning({
  workspaceId,
  projectId,
  graphs,
  geonamesSpec,
  submitRoomBatch,
  refreshSavedGraphs,
  onBindingFailed,
}: UsePlaceLookupProvisioningInput) {
  const { mutate } = useSWRConfig();
  const graphsRef = React.useRef(graphs);
  React.useLayoutEffect(() => {
    graphsRef.current = graphs;
  }, [graphs]);
  return React.useCallback(
    async ({
      name,
      radiusKm,
      credentialId,
      withNear = true,
    }: PlaceLookupProvisionOptions) => {
      if (!projectId)
        throw new Error("Save the Project before adding a lookup.");
      const graphId = createUuid();
      const nodeId = PLACE_LOOKUP_NODE_IDS.lookup;
      await submitRoomBatch([
        {
          kind: "add_graph",
          graph_id: graphId,
          name: name ?? nextPlaceLookupGraphName(graphsRef.current),
          document: buildGeoNamesToolGraphDocument({
            spec: geonamesSpec,
            radiusKm,
            withNear,
          }),
        },
      ]);
      refreshSavedGraphs();
      // A failed binding leaves a Graph worth keeping: its pane says the
      // account is missing and offers to add one. Throwing here would only
      // invite a second Graph on retry.
      try {
        await bindPlaceLookupAccount(
          { workspaceId, projectId, graphId, nodeId },
          credentialId,
        );
      } catch (error) {
        onBindingFailed(
          error instanceof Error
            ? `The lookup Graph was added, but its GeoNames account could not be set: ${error.message}`
            : "The lookup Graph was added, but its GeoNames account could not be set.",
        );
      }
      await mutate(
        (key) => Array.isArray(key) && key[0] === "live-tool-credentials",
      );
      return { graphId, nodeId };
    },
    [
      geonamesSpec,
      mutate,
      onBindingFailed,
      projectId,
      refreshSavedGraphs,
      submitRoomBatch,
      workspaceId,
    ],
  );
}
