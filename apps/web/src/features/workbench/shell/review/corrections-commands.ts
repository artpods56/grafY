import type {
  ArtifactRef,
  SavedGraphEdge,
  SavedGraphNode,
  SavedGraphOrigin,
} from "@/lib/api";

import { artifactCardValue } from "../../artifacts/artifact-card";
import type { GraphCommand } from "../../authoring/graph-document";

/**
 * Corrections as a visible step (§8.3, ADR 0028), pure. A Corrections step
 * follows (producer, port): its `items`/`item` input reads the producer's
 * output, its `corrected` input is a cardless origin holding the corrected
 * refs, and its hidden `entries` config says which item each ref replaces.
 * Every save is one batch of graph commands (C-4).
 */

export const LIST_CORRECTIONS_OPERATOR = "sequence.apply_corrections";
export const VALUE_CORRECTIONS_OPERATOR = "value.apply_correction";
const CORRECTIONS_OPERATORS: ReadonlySet<string> = new Set([
  LIST_CORRECTIONS_OPERATOR,
  VALUE_CORRECTIONS_OPERATOR,
]);
/** The input the corrected refs arrive on (both operators). */
export const CORRECTED_PORT = "corrected";

/** The operator's input and output port for a list or a single output. */
export function correctionsPort(isList: boolean): string {
  return isList ? "items" : "item";
}

export function isCorrectionsOperator(operatorId: string): boolean {
  return CORRECTIONS_OPERATORS.has(operatorId);
}

/** One correction: the item it is for, and the reading it was made on. */
export interface CorrectionEntry {
  readonly source_id: string | null;
  readonly based_on: string;
}

export interface CorrectionsDocument {
  readonly nodes: readonly Pick<
    SavedGraphNode,
    "id" | "operator_id" | "config"
  >[];
  readonly edges: readonly SavedGraphEdge[];
  readonly origins: readonly SavedGraphOrigin[];
}

/** A Corrections step as the document holds it. */
export interface CorrectionsStep {
  readonly nodeId: string;
  readonly producerId: string;
  readonly port: string;
  readonly isList: boolean;
  /** The edge from the producer into the step. */
  readonly inputEdgeId: string;
  readonly entries: readonly CorrectionEntry[];
  readonly origin: SavedGraphOrigin | null;
  /** The corrected refs, aligned with `entries`. */
  readonly refs: readonly ArtifactRef[];
}

function readEntries(config: unknown): CorrectionEntry[] {
  if (!config || typeof config !== "object") return [];
  const raw = (config as { entries?: unknown }).entries;
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((entry: unknown) => {
    if (!entry || typeof entry !== "object") return [];
    const { source_id: sourceId, based_on: basedOn } = entry as Record<
      string,
      unknown
    >;
    if (typeof basedOn !== "string") return [];
    return [
      {
        source_id: typeof sourceId === "string" ? sourceId : null,
        based_on: basedOn,
      },
    ];
  });
}

function originRefs(origin: SavedGraphOrigin | null): ArtifactRef[] {
  if (!origin) return [];
  const value = origin.value;
  return "item_refs" in value ? [...value.item_refs] : [value];
}

/** The Corrections step that reads (producer, port), if there is one. */
export function findCorrectionsStep(
  doc: CorrectionsDocument,
  producerId: string,
  port: string,
): CorrectionsStep | null {
  for (const edge of doc.edges) {
    if (edge.from_node !== producerId || edge.from_port !== port) continue;
    const node = doc.nodes.find((candidate) => candidate.id === edge.to_node);
    if (!node || !isCorrectionsOperator(node.operator_id)) continue;
    const isList = node.operator_id === LIST_CORRECTIONS_OPERATOR;
    if (edge.to_port !== correctionsPort(isList)) continue;
    const origin =
      doc.origins.find(
        (candidate) =>
          candidate.to_node === node.id && candidate.to_port === CORRECTED_PORT,
      ) ?? null;
    return {
      nodeId: node.id,
      producerId,
      port,
      isList,
      inputEdgeId: edge.id,
      entries: readEntries(node.config),
      origin,
      refs: originRefs(origin),
    };
  }
  return null;
}

/** What Review knows of one item of the output: its source and its reading. */
export interface CorrectionItem {
  /** `source_item_ids[k]`, when the output carries them. */
  readonly sourceId: string | null;
  /** The reading's artifact id. */
  readonly readingId: string;
}

/** One item's correction: its slot in `entries`, the ref, and whether it was read again. */
export interface ItemCorrection {
  readonly slot: number;
  readonly ref: ArtifactRef;
  /** The step read this item again after it was corrected (◐). */
  readonly newReading: boolean;
}

/**
 * The correction applied to each item, as the operator applies them: by
 * source id when every item carries one, else by the reading it was made on.
 */
export function itemCorrections(
  step: CorrectionsStep | null,
  items: readonly CorrectionItem[],
): (ItemCorrection | null)[] {
  if (!step) return items.map(() => null);
  const bySource = items.every((item) => item.sourceId !== null);
  return items.map((item) => {
    let slot = -1;
    if (bySource) {
      slot = step.entries.findIndex(
        (entry) =>
          entry.source_id !== null && entry.source_id === item.sourceId,
      );
    }
    if (slot < 0) {
      slot = step.entries.findIndex(
        (entry) =>
          (!bySource || entry.source_id === null) &&
          entry.based_on === item.readingId,
      );
    }
    const entry = step.entries[slot];
    const ref = step.refs[slot];
    if (!entry || !ref) return null;
    return { slot, ref, newReading: entry.based_on !== item.readingId };
  });
}

/** Entry slots no item of the list matches any more (§8.3 rule 4). */
export function orphanSlots(
  step: CorrectionsStep | null,
  items: readonly CorrectionItem[],
): number[] {
  if (!step) return [];
  const used = new Set(
    itemCorrections(step, items).flatMap((found) =>
      found ? [found.slot] : [],
    ),
  );
  return step.entries.flatMap((_, slot) => (used.has(slot) ? [] : [slot]));
}

/** The entry a new correction of `item` writes. */
export function entryFor(item: CorrectionItem): CorrectionEntry {
  return { source_id: item.sourceId, based_on: item.readingId };
}

function correctedValue(
  refs: readonly ArtifactRef[],
  isList: boolean,
  previous: SavedGraphOrigin | null,
): SavedGraphOrigin["value"] | null {
  if (refs.length === 0) return null;
  if (!isList) return refs[0] ?? null;
  return artifactCardValue(refs, previous?.value ?? null, { asSequence: true });
}

function writeCorrections(
  step: Pick<CorrectionsStep, "nodeId" | "isList" | "origin">,
  entries: readonly CorrectionEntry[],
  refs: readonly ArtifactRef[],
  newOriginId: () => string,
): GraphCommand[] {
  const commands: GraphCommand[] = [];
  const value = correctedValue(refs, step.isList, step.origin);
  if (value === null) {
    if (step.origin) {
      commands.push({ kind: "remove_origins", origin_ids: [step.origin.id] });
    }
  } else if (step.origin) {
    commands.push({
      kind: "update_origin",
      origin_id: step.origin.id,
      update: { value, source_card_ids: null },
    });
  } else {
    commands.push({
      kind: "add_origin",
      origin: {
        id: newOriginId(),
        to_node: step.nodeId,
        to_port: CORRECTED_PORT,
        to_plug: null,
        value,
        source_card_ids: null,
        collection_mode: "direct",
        conversion_path: [],
      },
    });
  }
  commands.push({
    kind: "update_node_configuration",
    node_id: step.nodeId,
    field: "entries",
    value: entries.map((entry) => ({ ...entry })),
  });
  return commands;
}

export interface AddCorrectionsStepInput {
  readonly doc: CorrectionsDocument;
  readonly producerId: string;
  readonly port: string;
  readonly isList: boolean;
  /** The new step, already placed and bound (its id, position, `T`). */
  readonly node: SavedGraphNode;
  readonly ref: ArtifactRef;
  readonly entry: CorrectionEntry;
  readonly newEdgeId: () => string;
  readonly newOriginId: () => string;
}

/**
 * The first save (§8.3 step 2, after the explicit confirm): add the step,
 * wire the producer into it, re-point every edge that read the producer's
 * port to the step's output, and hold the one correction.
 */
export function planAddCorrectionsStep(
  input: AddCorrectionsStepInput,
): GraphCommand[] {
  const { doc, producerId, port, isList, node } = input;
  const ioPort = correctionsPort(isList);
  const readers = doc.edges.filter(
    (edge) => edge.from_node === producerId && edge.from_port === port,
  );
  const commands: GraphCommand[] = [{ kind: "add_node", node }];
  if (readers.length > 0) {
    commands.push({
      kind: "remove_edges",
      edge_ids: readers.map((edge) => edge.id),
    });
  }
  commands.push({
    kind: "add_edge",
    edge: {
      id: input.newEdgeId(),
      from_node: producerId,
      from_port: port,
      to_node: node.id,
      to_port: ioPort,
      to_plug: null,
      enabled: true,
      collection_mode: "direct",
      projection: null,
      conversion_path: [],
    },
  });
  for (const edge of readers) {
    commands.push({
      kind: "add_edge",
      edge: {
        ...structuredClone(edge),
        id: input.newEdgeId(),
        from_node: node.id,
        from_port: ioPort,
      },
    });
  }
  commands.push(
    ...writeCorrections(
      { nodeId: node.id, isList, origin: null },
      [input.entry],
      [input.ref],
      input.newOriginId,
    ),
  );
  return commands;
}

/**
 * A later save (§8.3 step 3): replace the item's entry and ref at its slot,
 * or append them. Editing twice replaces the entry.
 */
export function planSaveCorrection(
  step: CorrectionsStep,
  slot: number | null,
  ref: ArtifactRef,
  entry: CorrectionEntry,
  newOriginId: () => string,
): GraphCommand[] {
  const entries = [...step.entries];
  const refs = [...step.refs];
  if (slot !== null && slot >= 0 && slot < entries.length) {
    entries[slot] = entry;
    refs[slot] = ref;
  } else if (!step.isList) {
    // A single output holds one correction at most.
    entries.splice(0, entries.length, entry);
    refs.splice(0, refs.length, ref);
  } else {
    entries.push(entry);
    refs.push(ref);
  }
  return writeCorrections(step, entries, refs, newOriginId);
}

/** Remove my correction, Use the new reading, Remove them: drop those slots. */
export function planRemoveCorrections(
  step: CorrectionsStep,
  slots: readonly number[],
  newOriginId: () => string,
): GraphCommand[] {
  const drop = new Set(slots);
  if (drop.size === 0) return [];
  const entries = step.entries.filter((_, slot) => !drop.has(slot));
  const refs = step.refs.filter((_, slot) => !drop.has(slot));
  return writeCorrections(step, entries, refs, newOriginId);
}

/** Keep my correction after a new reading: the entry now rests on it. */
export function planKeepCorrection(
  step: CorrectionsStep,
  slot: number,
  readingId: string,
): GraphCommand[] {
  const entry = step.entries[slot];
  if (!entry) return [];
  const entries = step.entries.map((candidate, at) =>
    at === slot ? { ...candidate, based_on: readingId } : { ...candidate },
  );
  return [
    {
      kind: "update_node_configuration",
      node_id: step.nodeId,
      field: "entries",
      value: entries,
    },
  ];
}

/** A step that reads a corrected output's raw port, past its Corrections step. */
export interface RawPortRead {
  readonly edgeId: string;
  readonly consumerId: string;
  readonly producerId: string;
  readonly correctionsId: string;
}

/** Every enabled edge that reads a producer's port its Corrections step also reads. */
export function rawPortReads(doc: CorrectionsDocument): RawPortRead[] {
  const out: RawPortRead[] = [];
  for (const node of doc.nodes) {
    if (!isCorrectionsOperator(node.operator_id)) continue;
    const isList = node.operator_id === LIST_CORRECTIONS_OPERATOR;
    const feed = doc.edges.find(
      (edge) =>
        edge.to_node === node.id && edge.to_port === correctionsPort(isList),
    );
    if (!feed) continue;
    for (const edge of doc.edges) {
      if (
        edge.id === feed.id ||
        edge.enabled === false ||
        edge.from_node !== feed.from_node ||
        edge.from_port !== feed.from_port ||
        edge.to_node === node.id
      ) {
        continue;
      }
      out.push({
        edgeId: edge.id,
        consumerId: edge.to_node,
        producerId: feed.from_node,
        correctionsId: node.id,
      });
    }
  }
  return out;
}

/** Use corrected text: one batch that re-points the raw edge to the step's output. */
export function planUseCorrected(
  doc: CorrectionsDocument,
  read: RawPortRead,
  newEdgeId: string,
): GraphCommand[] {
  const edge = doc.edges.find((candidate) => candidate.id === read.edgeId);
  const node = doc.nodes.find(
    (candidate) => candidate.id === read.correctionsId,
  );
  if (!edge || !node) return [];
  const isList = node.operator_id === LIST_CORRECTIONS_OPERATOR;
  return [
    { kind: "remove_edges", edge_ids: [edge.id] },
    {
      kind: "add_edge",
      edge: {
        ...structuredClone(edge),
        id: newEdgeId,
        from_node: node.id,
        from_port: correctionsPort(isList),
      },
    },
  ];
}

/**
 * Where "Add next step" and "Use in a step" attach for a step's output: the
 * output of its Corrections step when it has one (§8.3).
 */
export function correctedSourceOf(
  doc: CorrectionsDocument,
  producerId: string,
  port: string,
): { readonly nodeId: string; readonly port: string } {
  const step = findCorrectionsStep(doc, producerId, port);
  return step
    ? { nodeId: step.nodeId, port: correctionsPort(step.isList) }
    : { nodeId: producerId, port };
}

/** The producer outputs that have corrections, for the card's output row. */
export function correctionCounts(
  doc: CorrectionsDocument,
): Map<string, { readonly count: number; readonly stepId: string }> {
  const out = new Map<string, { count: number; stepId: string }>();
  for (const node of doc.nodes) {
    if (!isCorrectionsOperator(node.operator_id)) continue;
    const isList = node.operator_id === LIST_CORRECTIONS_OPERATOR;
    const feed = doc.edges.find(
      (edge) =>
        edge.to_node === node.id && edge.to_port === correctionsPort(isList),
    );
    if (!feed) continue;
    const count = readEntries(node.config).length;
    if (count === 0) continue;
    out.set(`${feed.from_node}:${feed.from_port}`, { count, stepId: node.id });
  }
  return out;
}

/** Every step downstream of `nodeId` along enabled edges, itself included. */
export function stepsFrom(
  nodeId: string,
  edges: readonly Pick<SavedGraphEdge, "from_node" | "to_node" | "enabled">[],
): string[] {
  const seen = new Set([nodeId]);
  const queue = [nodeId];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const edge of edges) {
      if (edge.from_node !== current || edge.enabled === false) continue;
      if (seen.has(edge.to_node)) continue;
      seen.add(edge.to_node);
      queue.push(edge.to_node);
    }
  }
  return [...seen];
}
