"use client";

import * as React from "react";

import type { SavedGraphOrigin } from "@/lib/api";

import { COLLECTION_PORT, collectionsWithoutSpare } from "./collection";
import type { GraphCommand } from "./graph-document";
import type { WorkflowEdge, WorkflowNode } from "./types";
import { createUuid } from "./uuid";

/**
 * Maintains the collection spare-plug invariant: every `sequence.collect` node
 * keeps one empty input plug for its next member. Filling it (via wire, card,
 * or Library drop) is followed by a new spare plug command.
 */
export function useCollectionSparePlug(input: {
  readonly enabled: boolean;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly SavedGraphOrigin[];
  readonly applyCommands: (commands: readonly GraphCommand[]) => void;
}): void {
  const { enabled, nodes, edges, origins, applyCommands } = input;
  React.useEffect(() => {
    if (!enabled) return;
    const missing = collectionsWithoutSpare(nodes, edges, origins);
    if (missing.length === 0) return;
    applyCommands(
      missing.map((nodeId) => ({
        kind: "add_input_plug" as const,
        node_id: nodeId,
        plug: { id: createUuid(), port: COLLECTION_PORT },
      })),
    );
  }, [applyCommands, edges, enabled, nodes, origins]);
}
