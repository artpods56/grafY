"use client";

import * as React from "react";

import type {
  ArtifactRef,
  LibraryItem,
  NodeRegistry,
  CanvasOrigin,
} from "@/lib/api";

import { catalogNodeSpecs } from "../../authoring/node-catalog";
import {
  workflowNodeIsSupported,
  type WorkflowEdge,
} from "../../authoring/types";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { CanvasAddFilesRequest } from "../canvas-host/useCanvasController";

import type { UseInStepRequest } from "./UseInStepDialog";
import type { UseInStepContext } from "./use-in-step-reducer";

/** A Library item as the ref a card and an origin hold. */
export function libraryItemRef(item: LibraryItem): ArtifactRef {
  return {
    artifact_id: item.artifact.artifact_id,
    artifact_type: item.artifact.artifact_type,
    schema_version: item.artifact.schema_version,
    content_hash: item.artifact.sha256 ?? null,
  };
}

/**
 * The two file dialogs' requests (Add files, Use in a step) and what Use in a
 * step reads from the open Graph: its steps, the pipes into them, the origins
 * and the catalog.
 */
export function useFilesDialogs(input: {
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly CanvasOrigin[];
  readonly registry: NodeRegistry | null;
}) {
  const { nodes, edges, origins, registry } = input;
  const [addFiles, setAddFiles] = React.useState<CanvasAddFilesRequest | null>(
    null,
  );
  const [useInStep, setUseInStep] = React.useState<UseInStepRequest | null>(
    null,
  );

  const context = React.useMemo<Omit<UseInStepContext, "refs">>(() => {
    const titles = new Map(
      nodes.map((node) => [node.id, node.data.spec.title]),
    );
    return {
      steps: nodes
        .filter((node) => workflowNodeIsSupported(node.data))
        .map((node) => ({
          id: node.id,
          title: node.data.spec.title,
          inputs: node.data.spec.inputs,
          outputs: node.data.spec.outputs,
          output_schema: node.data.spec.output_schema,
          port_steps: node.data.spec.port_steps,
          bindings: node.data.artifactTypeBindings,
        })),
      feeds: edges
        .filter((edge) => edge.data?.enabled !== false && edge.targetPort)
        .map((edge) => ({
          toNode: edge.target,
          toPort: edge.targetPort ?? "",
          fromTitle: titles.get(edge.source) ?? "",
        })),
      origins,
      catalog: registry ? catalogNodeSpecs(registry) : [],
      conversions: registry?.artifact_conversions ?? [],
    };
  }, [edges, nodes, origins, registry]);

  return {
    addFiles,
    openAddFiles: setAddFiles,
    closeAddFiles: () => setAddFiles(null),
    useInStep,
    useInStepContext: context,
    openUseInStep: (request: UseInStepRequest) => {
      if (request.refs.length > 0) setUseInStep(request);
    },
    closeUseInStep: () => setUseInStep(null),
  };
}
