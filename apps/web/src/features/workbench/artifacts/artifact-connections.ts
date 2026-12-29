import type {
  ArtifactConversionSpec,
  CanvasOrigin,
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
  ArtifactCardEdge,
  ArtifactCardNode,
  CanvasWorkflowNode,
} from "./card-presentation";
import type { ResolvedGraphSemantics } from "../authoring/graph-semantics";
import {
  portHasInstancePlugs,
  workflowNodeIsSupported,
} from "../authoring/types";
import {
  findInputPort,
  isConfigInputPort,
} from "../authoring/config-input-ports";

export const ARTIFACT_CARD_OUTPUT_HANDLE = "artifact-card-output";

export interface ArtifactCardConnection {
  readonly sourceCardId: string;
  readonly targetNodeId: string;
  readonly targetPort: string;
  readonly targetPlug?: string | null;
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
  feed: ArtifactCardEdge | undefined;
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
  card: ArtifactCardNode,
  feeds: readonly ArtifactCardEdge[],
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
  cards: readonly ArtifactCardNode[],
  feeds: readonly ArtifactCardEdge[],
  nodes: readonly CanvasWorkflowNode[],
  conversions: readonly ArtifactConversionSpec[],
) {
  const card = cards.find((card) => card.id === connection.sourceCardId);
  const node = nodes.find((node) => node.id === connection.targetNodeId);
  if (!card || !node || !workflowNodeIsSupported(node.data)) return null;
  const port = findInputPort(node.data.spec, connection.targetPort);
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
  if (
    !resolveArtifactDrop(payload, port, bindings, conversions, node.data.spec)
  )
    return null;
  return {
    payload,
    targetSpec: node.data.spec,
    target: { nodeId: node.id, portName: port.name, plugId },
    port,
    bindings,
    binding,
  };
}

/** Review owns these values and offers its own controls for changing them. */
function managedInput(operator: string, port: string) {
  if (operator === "table.apply_decisions") return port === "decisions";
  return (
    port === "corrected" &&
    (operator === "sequence.apply_corrections" ||
      operator === "value.apply_correction")
  );
}

/** Draw each contribution once, routing any remaining references together. */
export function artifactOriginConnections(
  cards: readonly ArtifactCardNode[],
  feeds: readonly ArtifactCardEdge[],
  nodes: readonly CanvasWorkflowNode[],
  origins: readonly CanvasOrigin[],
  semantics?: ResolvedGraphSemantics | null,
): ArtifactOriginEdge[] {
  const edges: ArtifactOriginEdge[] = [];
  for (const origin of origins) {
    const target = nodes.find((node) => node.id === origin.to_node);
    const port = findInputPort(target?.data.spec, origin.to_port);
    if (!target || !port) continue;
    const managed = managedInput(target.data.spec.operator_id, origin.to_port);
    if (managed && !origin.source_card_ids?.some(Boolean)) continue;
    const refs = cardArtifactRefs(origin.value);
    const resolved = semantics?.origins.get(origin.id);
    const connect = (cardId: string | null, referenceIndexes: number[]) => {
      const source = cardId ?? `origin:${origin.id}`;
      edges.push({
        id: `artifact-origin:${origin.id}:${source}`,
        type: ARTIFACT_ORIGIN_EDGE_TYPE,
        source,
        target: target.id,
        targetPort: origin.to_port,
        targetPlug: origin.to_plug ?? null,
        data: {
          originId: origin.id,
          referenceIndexes,
          ...(cardId === null
            ? { direct: referenceIndexes.map((index) => refs[index]!) }
            : {}),
          collectionMode: resolved?.collectionMode ?? origin.collection_mode,
          allowedCollectionModes: resolved
            ? [...resolved.allowedCollectionModes]
            : originCollectionModes(
                port,
                artifactDropPayload(origin.value).shape,
                target.data.spec,
              ),
        },
      });
    };
    const remaining = new Set(refs.keys());
    const owners = origin.source_card_ids;
    for (const card of cards) {
      if (!remaining.size) break;
      if (owners && !owners.includes(card.id)) continue;
      const value = artifactCardConnectionValue(card, feeds, nodes);
      if (
        !value ||
        value.artifact_type !== origin.value.artifact_type ||
        value.schema_version !== origin.value.schema_version
      )
        continue;
      // Older origins have no ownership array. Match available occurrences
      // in document order without letting another copy claim the same slot.
      const ids = new Set(
        cardArtifactRefs(value).map((ref) => ref.artifact_id),
      );
      const indexes = [...remaining].filter(
        (index) =>
          (!owners || owners[index] === card.id) &&
          ids.has(refs[index]!.artifact_id),
      );
      if (
        !indexes.length ||
        new Set(indexes.map((i) => refs[i]!.artifact_id)).size !== ids.size
      )
        continue;
      connect(card.id, indexes);
      for (const index of indexes) remaining.delete(index);
    }
    if (
      remaining.size &&
      !managed &&
      !isConfigInputPort(port) &&
      port.kind === "artifact"
    ) {
      connect(null, [...remaining]);
    }
  }
  return edges;
}
