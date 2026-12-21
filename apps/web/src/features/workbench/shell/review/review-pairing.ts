import type {
  ArtifactOutputValue,
  ArtifactRef,
  ArtifactRefSequence,
} from "@/lib/api";

import { unitFor, type ReviewUnit } from "./unit-for";

/**
 * Pairing an output's items with their sources (§8.6), pure and
 * fixture-tested. Nothing is guessed silently: a source is offered as paired
 * only when the stored output proves it (B4's `source_item_ids`, or the
 * mapped input's `sequence_id` equal to the output's `source_sequence_id`).
 * Every other upstream list can still be picked in Source ▾ and pages
 * alongside by position, marked unaligned.
 */

export interface PairingNode {
  readonly id: string;
  readonly title: string;
  /** Output port titles by port name. */
  readonly outputTitles?: Readonly<Record<string, string>>;
  /** Input port titles by port name. */
  readonly inputTitles?: Readonly<Record<string, string>>;
}

export interface PairingEdge {
  readonly source: string;
  readonly sourcePort: string;
  readonly target: string;
  readonly targetPort: string;
  readonly collectionMode: "direct" | "map";
  readonly enabled: boolean;
}

export interface PairingOrigin {
  readonly id: string;
  readonly toNode: string;
  readonly toPort: string;
  readonly collectionMode: "direct" | "map";
  readonly value: ArtifactOutputValue;
}

export type ArtifactKind = Pick<
  ArtifactRef,
  "artifact_type" | "schema_version"
>;

export interface ReviewPairingInput {
  readonly nodeId: string;
  readonly port: string;
  /** The stored output being reviewed. */
  readonly output: ArtifactOutputValue;
  readonly nodes: readonly PairingNode[];
  readonly edges: readonly PairingEdge[];
  readonly origins: readonly PairingOrigin[];
  /** An upstream step's stored output on `port`, once read; null otherwise. */
  readonly storedOutput: (
    nodeId: string,
    port: string,
  ) => ArtifactOutputValue | null;
  /** The catalog's preview kind of a type ("image", "pdf", "text"…). */
  readonly previewKindOf: (kind: ArtifactKind) => string | null;
}

/** MAP: item i has its own source. ONCE: one item, one source. none: no proof. */
export type PairingKind = "map" | "once" | "none";

/** One upstream level Source ▾ offers. */
export interface SourceLevel {
  /** `origin:{id}` for a list card or constant, `{node}:{port}` for a step's output. */
  readonly key: string;
  readonly title: string;
  /** Per output item: the item at this level, or null when there is none. */
  readonly refs: readonly (ArtifactRef | null)[];
  /** Proven to belong to each output item (false: paged alongside by position). */
  readonly aligned: boolean;
  readonly previewKind: string | null;
  /** A picture of a page: an image, a scan or a PDF. */
  readonly visual: boolean;
}

export interface ReviewPairing {
  readonly kind: PairingKind;
  /** The output's items: a list's refs, or the one ref of a single output. */
  readonly items: readonly ArtifactRef[];
  readonly isList: boolean;
  /** Nearest first. */
  readonly levels: readonly SourceLevel[];
  /** The level shown by default: the first paired picture, else the first paired level. */
  readonly defaultLevel: string | null;
  readonly unit: ReviewUnit;
}

const VISUAL_KINDS: ReadonlySet<string> = new Set([
  "image",
  "tiff",
  "tiff-window",
  "pdf",
]);
/** How far upstream the walk goes before it stops looking. */
const MAX_DEPTH = 6;

export function isRefSequence(
  value: ArtifactOutputValue | null | undefined,
): value is ArtifactRefSequence {
  return Boolean(value && "item_refs" in value);
}

/** A list's items, or the one ref of a single value. */
export function outputItems(value: ArtifactOutputValue): ArtifactRef[] {
  return isRefSequence(value) ? [...value.item_refs] : [value];
}

function stringArray(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((id) => typeof id === "string")
    ? (value as string[])
    : null;
}

/**
 * For each item of a mapped `output`, its index in the mapped input `list`,
 * or null when that cannot be proven. Null overall when nothing is provable.
 */
export function alignMapped(
  output: ArtifactRefSequence,
  list: ArtifactRefSequence | null,
): (number | null)[] | null {
  if (!list) return null;
  const count = output.item_refs.length;
  const metadata = output.metadata ?? {};
  const ids = stringArray(metadata.source_item_ids);
  if (ids && ids.length === count) {
    // The same file may sit in a list twice: hand out its positions in order.
    const positions = new Map<string, number[]>();
    list.item_refs.forEach((ref, index) => {
      positions.set(ref.artifact_id, [
        ...(positions.get(ref.artifact_id) ?? []),
        index,
      ]);
    });
    const used = new Map<string, number>();
    return ids.map((id) => {
      const found = positions.get(id) ?? [];
      const at = used.get(id) ?? 0;
      used.set(id, at + 1);
      return found[Math.min(at, found.length - 1)] ?? null;
    });
  }
  const sourceSequence = metadata.source_sequence_id;
  if (
    typeof sourceSequence === "string" &&
    list.sequence_id !== undefined &&
    sourceSequence === list.sequence_id &&
    list.item_refs.length === count
  ) {
    return output.item_refs.map((_, index) => index);
  }
  return null;
}

interface InputValue {
  readonly key: string;
  readonly title: string;
  readonly mode: "direct" | "map";
  readonly value: ArtifactOutputValue | null;
  /** The step and port it comes from, when it is another step's output. */
  readonly from: { readonly nodeId: string; readonly port: string } | null;
}

interface Walked {
  readonly kind: PairingKind;
  readonly levels: SourceLevel[];
}

function makeLevel(
  input: InputValue,
  refs: readonly (ArtifactRef | null)[],
  aligned: boolean,
  previewKindOf: ReviewPairingInput["previewKindOf"],
): SourceLevel {
  const lead = refs.find((ref): ref is ArtifactRef => ref !== null) ?? null;
  // A list names its items' type too, so an empty level still has a kind.
  const kindSource: ArtifactKind | null = lead ?? input.value ?? null;
  const previewKind = kindSource ? previewKindOf(kindSource) : null;
  return {
    key: input.key,
    title: input.title,
    refs,
    aligned,
    previewKind,
    visual: previewKind !== null && VISUAL_KINDS.has(previewKind),
  };
}

function unaligned(
  inputs: readonly InputValue[],
  count: number,
  previewKindOf: ReviewPairingInput["previewKindOf"],
): SourceLevel[] {
  return inputs.flatMap((input) => {
    if (!input.value) return [];
    const refs = outputItems(input.value);
    return [
      makeLevel(
        input,
        Array.from({ length: count }, (_, index) => refs[index] ?? null),
        false,
        previewKindOf,
      ),
    ];
  });
}

/**
 * Pairs each item of a stored output with its sources upstream (§8.6):
 * 1. MAP when one input edge or origin of the step reads `map`;
 * 2. item i's source is `source_item_ids[i]`, or item i of the mapped input
 *    when its `sequence_id` is the output's `source_sequence_id`;
 * 3. the walk goes on upstream through every level it can prove, and the
 *    first picture is the default source;
 * 4. a ONCE step's one item pairs with its single inputs;
 * 5. anything else (a join, a list read whole) has no matching source.
 */
export function reviewPairing(input: ReviewPairingInput): ReviewPairing {
  const items = outputItems(input.output);
  const byId = new Map(input.nodes.map((node) => [node.id, node]));

  const inputsOf = (nodeId: string): InputValue[] => {
    const node = byId.get(nodeId);
    const fromEdges = input.edges
      .filter((edge) => edge.enabled && edge.target === nodeId)
      .map<InputValue>((edge) => {
        const source = byId.get(edge.source);
        const portTitle =
          source?.outputTitles?.[edge.sourcePort] ?? edge.sourcePort;
        return {
          key: `${edge.source}:${edge.sourcePort}`,
          title: source ? `${source.title} › ${portTitle}` : portTitle,
          mode: edge.collectionMode,
          value: input.storedOutput(edge.source, edge.sourcePort),
          from: { nodeId: edge.source, port: edge.sourcePort },
        };
      });
    const fromOrigins = input.origins
      .filter((origin) => origin.toNode === nodeId)
      .map<InputValue>((origin) => ({
        key: `origin:${origin.id}`,
        title: node?.inputTitles?.[origin.toPort] ?? origin.toPort,
        mode: origin.collectionMode,
        value: origin.value,
        from: null,
      }));
    return [...fromEdges, ...fromOrigins];
  };

  const walk = (
    nodeId: string,
    value: ArtifactOutputValue,
    depth: number,
    seen: ReadonlySet<string>,
  ): Walked => {
    const count = outputItems(value).length;
    const inputs = inputsOf(nodeId);
    const mapped = inputs.filter((candidate) => candidate.mode === "map");
    const next = new Set(seen).add(nodeId);
    const deeper = (from: InputValue["from"], upstream: ArtifactOutputValue) =>
      from && depth < MAX_DEPTH && !next.has(from.nodeId)
        ? walk(from.nodeId, upstream, depth + 1, next)
        : null;

    if (mapped.length === 1 && isRefSequence(value)) {
      const [source] = mapped;
      const list = source && isRefSequence(source.value) ? source.value : null;
      const align = source ? alignMapped(value, list) : null;
      if (!source || !list || !align) {
        return {
          kind: "none",
          levels: unaligned(inputs, count, input.previewKindOf),
        };
      }
      const level = makeLevel(
        source,
        align.map((at) => (at === null ? null : (list.item_refs[at] ?? null))),
        true,
        input.previewKindOf,
      );
      const up = deeper(source.from, list);
      const composed = (up?.levels ?? [])
        .filter((candidate) => candidate.aligned)
        .map((candidate) => ({
          ...candidate,
          refs: align.map((at) =>
            at === null ? null : (candidate.refs[at] ?? null),
          ),
        }));
      return { kind: "map", levels: [level, ...composed] };
    }

    if (mapped.length === 0 && count === 1) {
      const levels: SourceLevel[] = [];
      for (const candidate of inputs) {
        if (!candidate.value) continue;
        if (isRefSequence(candidate.value)) {
          levels.push(...unaligned([candidate], 1, input.previewKindOf));
          continue;
        }
        levels.push(
          makeLevel(candidate, [candidate.value], true, input.previewKindOf),
        );
        const up = deeper(candidate.from, candidate.value);
        if (up && up.kind !== "none") {
          levels.push(...up.levels.filter((level) => level.aligned));
        }
      }
      return { kind: "once", levels };
    }

    return {
      kind: "none",
      levels: unaligned(inputs, count, input.previewKindOf),
    };
  };

  const walked = walk(input.nodeId, input.output, 0, new Set());
  // One entry per key: the nearest wins.
  const seenKeys = new Set<string>();
  const levels = walked.levels.filter((level) => {
    if (seenKeys.has(level.key)) return false;
    seenKeys.add(level.key);
    return true;
  });
  const pairedLevels = levels.filter((level) => level.aligned);
  const defaultLevel =
    walked.kind === "none"
      ? null
      : (pairedLevels.find((level) => level.visual) ?? pairedLevels[0] ?? null);
  const lead = items[0];
  const unit = unitFor(
    defaultLevel?.previewKind ?? (lead ? input.previewKindOf(lead) : null),
  );
  return {
    kind: walked.kind,
    items,
    isList: isRefSequence(input.output),
    levels,
    defaultLevel: defaultLevel?.key ?? null,
    unit,
  };
}

/** One failed source of a mapped step (§8.7), from `error_detail.items`. */
export interface FailedSource {
  /** 0-based position in the mapped input list. */
  readonly index: number;
  readonly ref: ArtifactRef | null;
  readonly reason: string;
}

/**
 * The failed sources a failed mapped step lists (`error_detail.items[].index`
 * → the mapped input's item), which the **Failed** filter pages through.
 */
export function failedSources(
  detail: Readonly<Record<string, unknown>> | null | undefined,
  list: ArtifactRefSequence | null,
): FailedSource[] {
  const items = detail?.items;
  if (!Array.isArray(items)) return [];
  return items.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const entry = raw as { index?: unknown; message?: unknown };
    if (typeof entry.index !== "number") return [];
    return [
      {
        index: entry.index,
        ref: list?.item_refs[entry.index] ?? null,
        reason: typeof entry.message === "string" ? entry.message : "",
      },
    ];
  });
}

/** The mapped input list of a step, when it reads exactly one list item by item. */
export function mappedInputList(
  nodeId: string,
  graph: Pick<ReviewPairingInput, "edges" | "origins" | "storedOutput">,
): ArtifactRefSequence | null {
  const edges = graph.edges.filter(
    (edge) =>
      edge.enabled && edge.target === nodeId && edge.collectionMode === "map",
  );
  const origins = graph.origins.filter(
    (origin) => origin.toNode === nodeId && origin.collectionMode === "map",
  );
  if (edges.length + origins.length !== 1) return null;
  const value = edges[0]
    ? graph.storedOutput(edges[0].source, edges[0].sourcePort)
    : (origins[0]?.value ?? null);
  return isRefSequence(value) ? value : null;
}
