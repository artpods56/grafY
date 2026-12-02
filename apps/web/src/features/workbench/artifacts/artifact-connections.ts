import type {
  ArtifactConversionSpec,
  SavedGraphOrigin,
  RunPortOutput,
  RunNodeResult,
  Port,
} from "@/lib/api";
import {
  artifactDropPayload,
  originCollectionModes,
  resolveArtifactDrop,
} from "./artifact-drop";
import { cardArtifactRefs, type ArtifactCardValue } from "./artifact-card";
import {
  formatArtifactTypeContract,
  type ArtifactTypeCatalog,
} from "./artifact-type-label";
import {
  ARTIFACT_ORIGIN_EDGE_TYPE,
  type ArtifactOriginEdge,
} from "./artifact-origin-edge";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
  CanvasWorkflowNode,
} from "./artifact-viewer";
import type { ResolvedGraphSemantics } from "../authoring/graph-semantics";
import {
  portHasInstancePlugs,
  workflowNodeIsSupported,
} from "../authoring/types";

export const ARTIFACT_CARD_OUTPUT_HANDLE = "artifact-card-output";

export interface ArtifactCardConnection {
  readonly sourceCardId: string;
  readonly targetNodeId: string;
  readonly targetPort: string;
  readonly targetPlug?: string | null;
}

/**
 * Releasing an output wire on empty canvas.
 *
 * A sequence always becomes a card that follows the output: that card is how
 * the sequence is passed on, including before the node has produced items.
 * A single output becomes a card once it has an artifact. Anything else
 * offers nodes that can take the output.
 */
export function outputReleasePlacesArtifactCard({
  onCanvas,
  portShape,
  hasMaterializedArtifacts,
}: {
  onCanvas: boolean;
  portShape: "one" | "many";
  hasMaterializedArtifacts: boolean;
}): boolean {
  if (!onCanvas) return false;
  return portShape === "many" || hasMaterializedArtifacts;
}

/** Describe the card value as an output for catalog compatibility checks. */
export function artifactCardOutputPort(
  value: ArtifactCardValue,
): Port & { direction: "output" } {
  const shape = "item_refs" in value ? "many" : "one";
  return {
    name: "artifact",
    title: "Artifact",
    direction: "output",
    kind: "artifact",
    artifact_type: {
      id: value.artifact_type,
      schema_version: value.schema_version,
    },
    shape,
    accepted_shapes: [shape],
    required: true,
    variadic: false,
    instance_plugs: false,
  };
}

/**
 * The heading for a discovery session that starts on an artifact card.
 * A workflow port keeps its own title; this is the card's contract instead
 * of the output port's generic "Artifact".
 */
export function artifactDiscoverySourceTitle(
  value: ArtifactCardValue,
  artifactTypes: ArtifactTypeCatalog,
): string {
  return formatArtifactTypeContract(
    { id: value.artifact_type, schema_version: value.schema_version },
    artifactTypes,
    "item_refs" in value,
  );
}

type ArtifactCardSource =
  | { kind: "fixed"; value: ArtifactCardValue | null; output: null }
  | { kind: "waiting"; value: null; output: null }
  | { kind: "output"; value: ArtifactCardValue; output: RunPortOutput };

/** Rendering and outgoing connections resolve the same exact output value. */
export function resolveArtifactCardSource({
  value,
  feed,
  run,
}: {
  value: ArtifactCardValue | null | undefined;
  feed: ArtifactViewerEdge | undefined;
  run: RunNodeResult | null | undefined;
}): ArtifactCardSource {
  if (!feed) return { kind: "fixed", value: value ?? null, output: null };
  const output =
    run?.status === "succeeded"
      ? run.outputs.find(
          (candidate: RunPortOutput) =>
            candidate.port === feed.data?.sourcePortName,
        )
      : undefined;
  if (!output || feed.data?.projection?.path.length) {
    return { kind: "waiting", value: null, output: null };
  }
  return { kind: "output", value: output.value, output };
}

/** A following card may pass only the current output, never its saved fallback. */
export function artifactCardConnectionValue(
  card: ArtifactViewerNode,
  feeds: readonly ArtifactViewerEdge[],
  nodes: readonly CanvasWorkflowNode[],
): ArtifactCardValue | null {
  const feed = feeds.find((edge) => edge.target === card.id);
  return resolveArtifactCardSource({
    value: card.data.artifactRef,
    feed,
    run: nodes.find((node) => node.id === feed?.source)?.data.run,
  }).value;
}

/** Resolve real canvas endpoints before applying the normal artifact-input rules. */
export function resolveArtifactCardConnection(
  connection: ArtifactCardConnection,
  cards: readonly ArtifactViewerNode[],
  feeds: readonly ArtifactViewerEdge[],
  nodes: readonly CanvasWorkflowNode[],
  conversions: readonly ArtifactConversionSpec[],
) {
  const card = cards.find((card) => card.id === connection.sourceCardId);
  const node = nodes.find((node) => node.id === connection.targetNodeId);
  if (!card || !node || !workflowNodeIsSupported(node.data)) return null;
  const port = node.data.spec.inputs.find(
    (port) => port.name === connection.targetPort,
  );
  if (!port || port.direction !== "input") return null;
  const plugId = connection.targetPlug ?? null;
  if (
    portHasInstancePlugs(port)
      ? !node.data.inputPlugs.some(
          (plug) => plug.id === plugId && plug.portName === port.name,
        )
      : plugId !== null
  )
    return null;
  const value = artifactCardConnectionValue(card, feeds, nodes);
  if (!value || cardArtifactRefs(value).length === 0) return null;
  const payload = artifactDropPayload(value);
  const variable = port.artifact_type_variable;
  const binding =
    variable && !node.data.artifactTypeBindings[variable]
      ? {
          variable,
          artifactType: {
            id: value.artifact_type,
            schema_version: value.schema_version,
          },
        }
      : null;
  const bindings = binding
    ? {
        ...node.data.artifactTypeBindings,
        [binding.variable]: binding.artifactType,
      }
    : node.data.artifactTypeBindings;
  if (!resolveArtifactDrop(payload, port, bindings, conversions)) return null;
  return {
    payload,
    target: { nodeId: node.id, portName: port.name, plugId },
    port,
    bindings,
    binding,
  };
}

/** Draw saved artifact inputs from the cards that still display those exact values. */
export function artifactOriginConnections(
  cards: readonly ArtifactViewerNode[],
  feeds: readonly ArtifactViewerEdge[],
  nodes: readonly CanvasWorkflowNode[],
  origins: readonly SavedGraphOrigin[],
  semantics?: ResolvedGraphSemantics | null,
): ArtifactOriginEdge[] {
  const edges: ArtifactOriginEdge[] = [];
  for (const origin of origins) {
    const target = nodes.find((node) => node.id === origin.to_node);
    const port = target?.data.spec.inputs.find(
      (port) => port.name === origin.to_port,
    );
    if (!target || !port) continue;
    const resolvedOrigin = semantics?.origins.get(origin.id);
    const remaining = new Set(
      cardArtifactRefs(origin.value).map((ref) => ref.artifact_id),
    );
    for (const card of cards) {
      if (
        origin.source_card_ids != null &&
        !origin.source_card_ids.includes(card.id)
      )
        continue;
      const value = artifactCardConnectionValue(card, feeds, nodes);
      const refs = cardArtifactRefs(value);
      if (
        !value ||
        value.artifact_type !== origin.value.artifact_type ||
        value.schema_version !== origin.value.schema_version ||
        refs.length === 0 ||
        !refs.every((ref) => remaining.has(ref.artifact_id))
      )
        continue;
      edges.push({
        id: `artifact-origin:${origin.id}:${card.id}`,
        type: ARTIFACT_ORIGIN_EDGE_TYPE,
        source: card.id,
        target: target.id,
        targetPort: origin.to_port,
        targetPlug: origin.to_plug ?? null,
        data: {
          originId: origin.id,
          collectionMode:
            resolvedOrigin?.collectionMode ?? origin.collection_mode,
          allowedCollectionModes: resolvedOrigin
            ? [...resolvedOrigin.allowedCollectionModes]
            : originCollectionModes(
                port,
                artifactDropPayload(origin.value).shape,
              ),
        },
      });
      if (origin.source_card_ids == null) {
        for (const ref of refs) remaining.delete(ref.artifact_id);
        if (remaining.size === 0) break;
      }
    }
  }
  return edges;
}
