import type { PythonAddInputRequest } from "@/lib/api/contract";
import { supportsPythonType } from "../authoring/python-editor/python-input";
import type {
  ArtifactConversionSpec,
  ArtifactTypeKey,
  Port,
  CanvasOrigin,
} from "@/lib/api";
import { artifactCardValue, cardArtifactRefs } from "./artifact-card";
import { artifactTypeKey } from "./artifact-type-key";
import { shortestConversionPathsToAny } from "../authoring/connection-routes";
import {
  acceptedPortShapes,
  originCollectionModes,
  resolvedPortArtifactType,
  type MapTarget,
  type WorkflowEdge,
} from "../authoring/types";

export { originCollectionModes };
import type { GraphCommand } from "../authoring/graph-document";
import { createUuid } from "../authoring/uuid";

/**
 * The cards one drag carries: an artifact-card payload per card, in the order
 * they should land. A drag of a single card is a list of one.
 */
export const ARTIFACT_GROUPS_DATA_TYPE = "application/x-grafy-artifact-groups";

/**
 * Marks a grouped drag as one whole Library folder, and names it. The groups it
 * rides with are the folder's artifacts split by type; the marker is what lets
 * a drop that finds several types ask which to place instead of placing all.
 */
export const ARTIFACT_FOLDER_DATA_TYPE = "application/x-grafy-artifact-folder";

export type ArtifactDropValue = CanvasOrigin["value"];

export interface ArtifactDropPayload {
  readonly value: ArtifactDropValue;
  readonly shape: "one" | "many";
}

export interface ArtifactDropTarget {
  readonly addPythonInput?: true;
  readonly nodeId: string;
  readonly portName: string;
  readonly plugId: string | null;
}

export interface ArtifactDropResolution {
  readonly conversionPath: readonly { id: string; version: number }[];
  /** `map` when a sequence feeds an input that takes one item at a time. */
  readonly collectionMode: CanvasOrigin["collection_mode"];
}

export interface ArtifactDropGraphState {
  readonly targetSpec?: MapTarget;
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly CanvasOrigin[];
  readonly conversions: readonly ArtifactConversionSpec[];
}

export function artifactDropPayload(
  value: ArtifactDropValue,
): ArtifactDropPayload {
  return {
    value,
    shape: "item_refs" in value ? "many" : "one",
  };
}

export function writeArtifactDrop(
  dataTransfer: DataTransfer,
  value: ArtifactDropValue,
): void {
  writeArtifactDropGroups(dataTransfer, [artifactDropPayload(value)]);
}

/** Whether one drag carries a Grafy artifact rather than page text or a file. */
export function isArtifactDrop(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types ?? []).includes(
    ARTIFACT_GROUPS_DATA_TYPE,
  );
}

/** One payload from parsed JSON, or null when it is not a payload we wrote. */
function parseArtifactDropPayload(parsed: unknown): ArtifactDropPayload | null {
  if (!parsed || typeof parsed !== "object") return null;
  if (!("value" in parsed) || !("shape" in parsed)) return null;
  const value = parsed.value;
  const shape = parsed.shape;
  if (!value || typeof value !== "object") return null;
  if (shape !== "one" && shape !== "many") return null;
  if (shape === "many" && !("item_refs" in value)) return null;
  if (shape === "one" && "item_refs" in value) return null;
  return { value: value as ArtifactDropValue, shape };
}

export function readArtifactDrop(
  dataTransfer: DataTransfer,
): ArtifactDropPayload | null {
  return readArtifactDropGroups(dataTransfer)[0] ?? null;
}

/** Every card one drag asks for, in the order they should land. */
export function readArtifactDropGroups(
  dataTransfer: DataTransfer,
): ArtifactDropPayload[] {
  const raw = dataTransfer.getData(ARTIFACT_GROUPS_DATA_TYPE);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed
        .map((entry) => parseArtifactDropPayload(entry))
        .filter((entry): entry is ArtifactDropPayload => entry !== null);
    }
  } catch {
    // A malformed groups payload reads as no drag.
  }
  return [];
}

/** Write a drag of one or more cards. */
export function writeArtifactDropGroups(
  dataTransfer: DataTransfer,
  payloads: readonly ArtifactDropPayload[],
): void {
  if (payloads.length === 0) return;
  dataTransfer.setData(ARTIFACT_GROUPS_DATA_TYPE, JSON.stringify(payloads));
  dataTransfer.effectAllowed = "copy";
}

/** Mark the drag as a Library folder: see {@link ARTIFACT_FOLDER_DATA_TYPE}. */
export function writeArtifactDropFolder(
  dataTransfer: DataTransfer,
  folderName: string,
): void {
  dataTransfer.setData(ARTIFACT_FOLDER_DATA_TYPE, folderName);
}

/** The folder a drag was picked up as, or null when it is not a folder drag. */
export function readArtifactDropFolder(
  dataTransfer: DataTransfer,
): { readonly name: string } | null {
  if (
    !Array.from(dataTransfer.types ?? []).includes(ARTIFACT_FOLDER_DATA_TYPE)
  ) {
    return null;
  }
  return { name: dataTransfer.getData(ARTIFACT_FOLDER_DATA_TYPE) };
}

/**
 * Read the drop target's live identity off its own row element. React Flow
 * writes `data-handleid` once at mount, so a handle attribute reports the row's
 * previous plug; the row carries the identity that is current at drop time.
 */
export function artifactDropTargetFromRow(
  row: HTMLElement,
): ArtifactDropTarget | null {
  const nodeId = row.dataset.inputNodeId;
  const portName = row.dataset.inputPortName ?? row.dataset.inputPlugPort;
  if (!nodeId || !portName) return null;
  return {
    nodeId,
    portName,
    plugId: row.dataset.inputPlugId ?? null,
    ...(row.dataset.addPythonInput === "true" ? { addPythonInput: true } : {}),
  };
}

export function pythonOriginInput(
  payload: ArtifactDropPayload,
  sourceCardId?: string,
): PythonAddInputRequest | null {
  const type = artifactTypeForValue(payload.value);
  const refs = cardArtifactRefs(payload.value);
  if (!supportsPythonType(type) || !refs.length) return null;
  return {
    name_hint: type.id.split(".").at(-1) || "value",
    artifact_type: type,
    shape: payload.shape,
    required: true,
    origin: {
      value: payload.value,
      role: "constant",
      collection_mode: "direct",
      conversion_path: [],
      source_card_ids: refs.map(() => sourceCardId ?? null),
    },
  };
}

function artifactTypeForValue(value: ArtifactDropValue): ArtifactTypeKey {
  return {
    id: value.artifact_type,
    schema_version: value.schema_version,
  };
}

export function resolveArtifactDrop(
  payload: ArtifactDropPayload,
  port: Port,
  bindings: Readonly<Record<string, ArtifactTypeKey>>,
  conversions: readonly ArtifactConversionSpec[],
  targetSpec?: MapTarget,
): ArtifactDropResolution | null {
  if (port.direction !== "input") return null;
  const collectionMode = originCollectionModes(
    port,
    payload.shape,
    targetSpec,
  )[0];
  if (!collectionMode) return null;
  const source = artifactTypeForValue(payload.value);
  const accepted = [
    resolvedPortArtifactType(port, bindings),
    ...(port.also_accepts ?? []),
  ].filter((candidate): candidate is ArtifactTypeKey => candidate !== null);
  if (!accepted.length) return null;
  if (
    accepted.some(
      (candidate) => artifactTypeKey(candidate) === artifactTypeKey(source),
    )
  ) {
    return { conversionPath: [], collectionMode };
  }
  const paths = shortestConversionPathsToAny(source, accepted, conversions);
  if (!paths || paths.length !== 1) return null;
  const [path] = paths;
  if (!path) return null;
  return {
    conversionPath: path.map(({ key }) => ({
      id: key.id,
      version: key.version,
    })),
    collectionMode,
  };
}

function portAcceptsOnlySequences(port: Port): boolean {
  const accepted = acceptedPortShapes(port);
  return accepted.includes("many") && !accepted.includes("one");
}

/** One artifact, stored as a sequence, for a port that cannot take a single. */
function sequenceOfOne(dropped: ArtifactDropValue): ArtifactDropValue {
  if (!("artifact_id" in dropped)) return dropped;
  return artifactCardValue([dropped], null, { asSequence: true }) ?? dropped;
}

/**
 * A `many` input groups same-type drops into one ordered sequence. A port that
 * accepts only sequences stores even the first artifact as a sequence of one.
 * A dropped sequence, a converted value, and a value of another artifact type
 * each replace the slot, because one origin cannot hold two artifact types and
 * a conversion path describes one source contract.
 */
function collectedOriginValue(
  payload: ArtifactDropPayload,
  port: Port,
  existing: CanvasOrigin | undefined,
  conversionPath: ArtifactDropResolution["conversionPath"],
): ArtifactDropValue {
  const dropped = payload.value;
  if (payload.shape === "many" || !acceptedPortShapes(port).includes("many")) {
    return dropped;
  }
  // A conversion describes one source contract, so it is not appended onto a
  // sequence that may already hold something else. A many-only port still
  // needs that one source wrapped, or the input cannot run.
  if (conversionPath.length) {
    return portAcceptsOnlySequences(port) ? sequenceOfOne(dropped) : dropped;
  }
  const prior = existing?.value;
  if (
    !("artifact_id" in dropped) ||
    !prior ||
    prior.artifact_type !== dropped.artifact_type ||
    prior.schema_version !== dropped.schema_version
  ) {
    return portAcceptsOnlySequences(port) ? sequenceOfOne(dropped) : dropped;
  }
  if ("item_refs" in prior) {
    return {
      artifact_type: prior.artifact_type,
      schema_version: prior.schema_version,
      item_refs: [...prior.item_refs, dropped],
      ordered: prior.ordered,
      index_key: prior.index_key,
      sequence_id: prior.sequence_id ?? createUuid(),
      ...(prior.metadata ? { metadata: prior.metadata } : {}),
    };
  }
  return {
    artifact_type: dropped.artifact_type,
    schema_version: dropped.schema_version,
    item_refs: [prior, dropped],
    ordered: true,
    index_key: "order_index",
    sequence_id: createUuid(),
  };
}

/**
 * Commands one deliberate drop means, or null when the port refuses it.
 *
 * Acceptance uses the port's declared accepted set and a unique shortest
 * declared conversion, exactly like an edge. A projection is never selected,
 * because it is a titled choice among several nested fields and a drop is a
 * single gesture. A refused or ambiguous drop returns null, so the caller
 * writes nothing and the input keeps the state it had.
 */
export function artifactDropCommands(
  payload: ArtifactDropPayload,
  target: ArtifactDropTarget,
  port: Port,
  bindings: Readonly<Record<string, ArtifactTypeKey>>,
  state: ArtifactDropGraphState,
  sourceCardId?: string,
): GraphCommand[] | null {
  const resolution = resolveArtifactDrop(
    payload,
    port,
    bindings,
    state.conversions,
    state.targetSpec,
  );
  if (!resolution) return null;

  const existing = state.origins.find(
    (origin) =>
      origin.to_node === target.nodeId &&
      origin.to_port === target.portName &&
      (origin.to_plug ?? null) === target.plugId,
  );
  const value = collectedOriginValue(
    payload,
    port,
    existing,
    resolution.conversionPath,
  );
  const appendsToExisting =
    existing !== undefined &&
    payload.shape === "one" &&
    acceptedPortShapes(port).includes("many") &&
    resolution.conversionPath.length === 0 &&
    existing.value.artifact_type === payload.value.artifact_type &&
    existing.value.schema_version === payload.value.schema_version;
  const priorCardIds = appendsToExisting
    ? (existing.source_card_ids ?? [])
    : [];
  // One visible wire from this card to this slot represents one contribution.
  if (appendsToExisting && sourceCardId && priorCardIds.includes(sourceCardId))
    return [];
  // Legacy appends stay value-matched until their existing owners are known.
  const sourceCardIds =
    appendsToExisting && existing.source_card_ids == null
      ? null
      : [
          ...priorCardIds,
          ...cardArtifactRefs(payload.value).map(() => sourceCardId ?? null),
        ];
  // A sequence replacing a mapped sequence keeps being mapped.
  const collectionMode =
    resolution.collectionMode === "map" ||
    (existing?.collection_mode === "map" &&
      originCollectionModes(port, payload.shape, state.targetSpec).includes(
        "map",
      ))
      ? "map"
      : "direct";
  // An origin and an enabled edge never satisfy one input, so a deliberate
  // drop over a wired input removes that edge. A disabled edge may wait beside
  // the origin and is left alone.
  const enabledEdgeIds = state.edges
    .filter((edge) => {
      if (edge.data?.enabled === false || edge.target !== target.nodeId) {
        return false;
      }
      return (
        edge.targetPort === target.portName &&
        (edge.targetPlug ?? null) === target.plugId
      );
    })
    .map((edge) => edge.id);
  const commands: GraphCommand[] = [];
  if (enabledEdgeIds.length) {
    commands.push({ kind: "remove_edges", edge_ids: enabledEdgeIds });
  }
  if (existing) {
    commands.push({
      kind: "update_origin",
      origin_id: existing.id,
      update: {
        value,
        source_card_ids: sourceCardIds,
        collection_mode: collectionMode,
        conversion_path: resolution.conversionPath,
      },
    });
    return commands;
  }
  commands.push({
    kind: "add_origin",
    origin: {
      id: `origin-${createUuid()}`,
      to_node: target.nodeId,
      to_port: target.portName,
      to_plug: target.plugId,
      role: "constant",
      value,
      source_card_ids: sourceCardIds,
      collection_mode: collectionMode,
      conversion_path: resolution.conversionPath,
    },
  });
  return commands;
}
