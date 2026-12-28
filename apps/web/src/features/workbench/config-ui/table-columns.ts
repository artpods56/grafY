import type {
  NodeSpec,
  Port,
  CanvasOrigin,
  TableIdentityHint,
} from "@/lib/api";

import { cardArtifactRefs } from "../artifacts/artifact-card";
import { schemaFields, type SchemaField } from "./config-schema";

/**
 * Which table a column-naming config field reads, and where that table comes
 * from on the canvas. The listing itself lives in a stored artifact, so a
 * source says whose output to read before anyone can be asked to pick a name.
 */

/** One column of the upstream table, as the table schema endpoint names it. */
export interface PortTableColumn {
  readonly id: string;
  readonly title: string;
  readonly value_type: string;
  readonly identity_hint?: TableIdentityHint;
}

export type ReviewHints = Port["review"];
export type ReviewSample = readonly Readonly<Record<string, unknown>>[];

export function outputReviewHints(
  outputs: NodeSpec["outputs"] | undefined,
  name: string | null,
): ReviewHints {
  const hints = outputs?.find((output) => output.name === name)?.review;
  if (
    hints?.candidate_port &&
    !outputs?.some((port) => port.name === hints.candidate_port)
  ) {
    return { ...hints, candidate_port: null };
  }
  return hints;
}

/** What feeds one input port: an edge, a Library drop, or nothing yet. */
export type PortTableSource =
  | { readonly kind: "unconnected"; readonly portLabel: string }
  | {
      readonly kind: "declared";
      readonly columns: readonly PortTableColumn[];
      readonly sourceLabel: string;
    }
  | {
      readonly kind: "origin";
      readonly artifactId: string;
      readonly sourceLabel: string;
    }
  | {
      readonly kind: "edge";
      readonly producerNodeId: string;
      readonly producerPort: string;
      readonly review?: ReviewHints;
      /** The producer's stored output; null when it has never run. */
      readonly producerResultFingerprint: string | null;
      readonly sourceLabel: string;
    };

/** What the column listing for one port looks like from the field's side. */
export type PortTableColumnState =
  | { readonly status: "unconnected"; readonly portLabel: string }
  | { readonly status: "not_run"; readonly sourceLabel: string }
  | { readonly status: "loading"; readonly sourceLabel: string }
  | {
      readonly status: "ready";
      readonly columns: readonly PortTableColumn[];
      readonly sampleRows?: ReviewSample;
      readonly sourceLabel: string;
    }
  | {
      readonly status: "error";
      readonly message: string;
      readonly sourceLabel: string;
    };

/** Where to read a stored table from, and when to read it again. */
export interface TableColumnFetchScope {
  readonly workspaceId: string;
  readonly projectId: string | null;
  /** The room's instance revision: each bump re-reads the stored output. */
  readonly refreshToken: number;
}

/** What a column picker is pointed at, before any value is read. */
export interface PortTableSourcesInput {
  readonly nodeId: string;
  readonly spec: Pick<NodeSpec, "config_schema" | "inputs">;
  readonly nodes: readonly {
    readonly id: string;
    readonly title: string;
    readonly outputs?: NodeSpec["outputs"];
  }[];
  readonly edges: readonly {
    readonly source: string;
    readonly sourcePort: string;
    readonly target: string;
    readonly targetPort: string;
    readonly enabled?: boolean;
  }[];
  readonly origins: readonly CanvasOrigin[];
  /** The producer steps' stored output fingerprints, by step id. */
  readonly fingerprintsByNodeId: Readonly<
    Record<string, string | null | undefined>
  >;
  /** A Library card's own name, so a dropped table is not called "table". */
  readonly cardTitlesById?: Readonly<Record<string, string | undefined>>;
}

interface SchemaPortReferences {
  readonly ports: Set<string>;
  readonly columnSpecs: Map<string, NonNullable<SchemaField["columnFromPort"]>>;
}

function addFieldPortReferences(
  field: SchemaField,
  references: SchemaPortReferences,
): void {
  if (field.columnFromPort) {
    references.ports.add(field.columnFromPort.port);
    if (!references.columnSpecs.has(field.columnFromPort.port)) {
      references.columnSpecs.set(
        field.columnFromPort.port,
        field.columnFromPort,
      );
    }
  }
  if (field.schemaFieldFromPort) {
    references.ports.add(field.schemaFieldFromPort.port);
  }
  if (field.type === "object") {
    for (const child of field.fields) addFieldPortReferences(child, references);
  } else if (field.type === "object-list") {
    for (const child of field.itemFields) {
      addFieldPortReferences(child, references);
    }
  } else if (field.type === "discriminated-union") {
    for (const branch of field.branches) {
      for (const child of branch.fields) {
        addFieldPortReferences(child, references);
      }
    }
  }
}

function schemaPortReferences(rawSchema: unknown): SchemaPortReferences {
  const references: SchemaPortReferences = {
    ports: new Set<string>(),
    columnSpecs: new Map(),
  };
  for (const field of schemaFields(rawSchema)) {
    addFieldPortReferences(field, references);
  }
  return references;
}

/**
 * The input ports the node's config fields name something of — a table's
 * column, an answer format's field — in the order the schema first mentions
 * them. Ports no field points at are not listed: a picker is the only reason
 * to read what is stored there.
 */
export function portsReferencedBySchema(rawSchema: unknown): string[] {
  return [...schemaPortReferences(rawSchema).ports];
}

/** The step a wired input reads from, named the way the canvas names it. */
function edgeSource(
  edge: PortTableSourcesInput["edges"][number],
  input: PortTableSourcesInput,
): PortTableSource {
  const producer = input.nodes.find((node) => node.id === edge.source);
  const review = outputReviewHints(producer?.outputs, edge.sourcePort);
  return {
    kind: "edge",
    producerNodeId: edge.source,
    producerPort: edge.sourcePort,
    producerResultFingerprint: input.fingerprintsByNodeId[edge.source] ?? null,
    sourceLabel: producer?.title?.trim() || edge.source,
    ...(review ? { review } : {}),
  };
}

/** The Library table dropped on this port, or null when nothing was dropped. */
function originSource(
  port: string,
  input: PortTableSourcesInput,
): PortTableSource | null {
  const origin = input.origins.find(
    (candidate) =>
      candidate.to_node === input.nodeId && candidate.to_port === port,
  );
  const ref = origin ? cardArtifactRefs(origin.value)[0] : undefined;
  if (!ref) return null;
  const sourceCardId = origin?.source_card_ids?.find(
    (id): id is string => typeof id === "string" && id.length > 0,
  );
  const cardTitle =
    (sourceCardId ? input.cardTitlesById?.[sourceCardId]?.trim() : undefined) ||
    input.cardTitlesById?.[ref.artifact_id]?.trim();
  return {
    kind: "origin",
    artifactId: ref.artifact_id,
    sourceLabel: cardTitle || "Library table",
  };
}

function portLabelFor(port: string, input: PortTableSourcesInput): string {
  return (
    input.spec.inputs
      .find((candidate) => candidate.name === port)
      ?.title?.trim() || port
  );
}

function sourceForPort(
  port: string,
  input: PortTableSourcesInput,
): PortTableSource {
  const edge = input.edges.find(
    (candidate) =>
      candidate.target === input.nodeId &&
      candidate.targetPort === port &&
      candidate.enabled !== false,
  );
  if (edge) return edgeSource(edge, input);
  return (
    originSource(port, input) ?? {
      kind: "unconnected",
      portLabel: portLabelFor(port, input),
    }
  );
}

/**
 * Where each column-naming field's table comes from, keyed by input port.
 * An enabled edge wins over a dropped table, because what is wired is what
 * runs; a port with neither has no listing to show until it is connected.
 */
export function resolvePortTableSources(
  input: PortTableSourcesInput,
): Record<string, PortTableSource> {
  const sources: Record<string, PortTableSource> = {};
  const references = schemaPortReferences(input.spec.config_schema);
  for (const port of references.ports) {
    const primary = sourceForPort(port, input);
    const alternate = references.columnSpecs.get(port)?.alternate;
    if (primary.kind !== "unconnected" || !alternate) {
      sources[port] = primary;
      continue;
    }
    const alternateSource = sourceForPort(alternate.port, input);
    sources[port] =
      alternateSource.kind !== "unconnected"
        ? {
            kind: "declared",
            columns: alternate.columns,
            sourceLabel: alternateSource.sourceLabel,
          }
        : primary;
  }
  return sources;
}

/**
 * The columns the field expects, then the rest of the table. The others stay
 * in the listing: a text column holding numbers is still a fair pick.
 */
export function orderColumnsForField(
  columns: readonly PortTableColumn[],
  valueTypes?: readonly string[],
): { matching: PortTableColumn[]; other: PortTableColumn[] } {
  const matching: PortTableColumn[] = [];
  const other: PortTableColumn[] = [];
  if (!valueTypes || valueTypes.length === 0) {
    return { matching: [...columns], other };
  }
  const wanted = new Set(valueTypes);
  for (const column of columns) {
    (wanted.has(column.value_type) ? matching : other).push(column);
  }
  return { matching, other };
}

/** Columns whose title, id, or value type contains the query, any case. */
export function filterPortColumns(
  columns: readonly PortTableColumn[],
  query: string,
): PortTableColumn[] {
  const needle = query.trim().toLowerCase();
  if (needle.length === 0) return [...columns];
  return columns.filter(
    (column) =>
      column.title.toLowerCase().includes(needle) ||
      column.id.toLowerCase().includes(needle) ||
      column.value_type.toLowerCase().includes(needle),
  );
}

/**
 * Whether a stored value names one column: any exact id, or a title only one
 * column carries. The same rule as `resolve_table_column` on the server, so a
 * field is never quiet about a name a run would reject, or loud about one it
 * would accept.
 */
export function columnMatchesValue(
  columns: readonly PortTableColumn[],
  rawValue: string,
): boolean {
  if (columns.some((column) => column.id === rawValue)) return true;
  return columns.filter((column) => column.title === rawValue).length === 1;
}

const KEY_COLUMN_NAMES = ["id", "key", "record_key", "seat_id"];
const LABEL_COLUMN_NAMES = [
  "name",
  "label",
  "title",
  "seat",
  "seat_name",
  "seat_raw",
  "place",
  "place_name",
  "toponym",
];
const LONGITUDE_NAMES = [
  "lon",
  "lng",
  "longitude",
  "x",
  "coord_lon",
  "decided_lon",
];
const EXACT_LONGITUDE_NAMES = ["lon", "longitude"];
const LATITUDE_NAMES = ["lat", "latitude", "y", "coord_lat", "decided_lat"];
const EXACT_LATITUDE_NAMES = ["lat", "latitude"];
const NUMERIC_VALUE_TYPES = new Set([
  "number",
  "integer",
  "decimal",
  "float",
  "int",
  "double",
]);

/** `Seat Id` and `seat_id` name the same column to a person and to the config. */
function normalizedName(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s-]+/g, "_");
}

function columnNameIsAny(
  column: PortTableColumn,
  names: readonly string[],
): boolean {
  const id = normalizedName(column.id);
  const title = normalizedName(column.title);
  return names.some((name) => id === name || title === name);
}

function isCoordinateColumn(column: PortTableColumn): boolean {
  return NUMERIC_VALUE_TYPES.has(column.value_type);
}

function isTextColumn(column: PortTableColumn): boolean {
  return column.value_type === "text";
}

/** True when the field holds nothing a run could read as a column name. */
function isUnsetColumn(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    (typeof value === "string" && value.trim() === "")
  );
}

export function needsReviewSample(
  config: Readonly<Record<string, unknown>> = {},
): boolean {
  return config.mode !== "candidate_groups" && isUnsetColumn(config.key_column);
}

const WKT_GEOMETRY_RE =
  /^\s*(SRID=\d+;\s*)?(POINT|MULTIPOINT|LINESTRING|MULTILINESTRING|POLYGON|MULTIPOLYGON|GEOMETRYCOLLECTION)\b/i;

function hasUniqueKeys(columnId: string, rows: ReviewSample): boolean {
  const seen = new Set<string>();
  for (const row of rows) {
    const value = row[columnId];
    if (value == null || typeof value === "object") return false;
    const key = String(value);
    if (!key.trim() || WKT_GEOMETRY_RE.test(key) || seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/** Port bindings identify the subject when a row also holds another entity's ID. */
export function findSafeKeyColumn(
  columns: readonly PortTableColumn[],
  rows?: ReviewSample,
  review?: ReviewHints,
): string | null {
  const available = columns.filter((column) => {
    if (
      column.identity_hint === "ordinal" ||
      column.identity_hint === "run_metadata"
    )
      return false;
    if (
      isCoordinateColumn(column) &&
      (columnNameIsAny(column, LONGITUDE_NAMES) ||
        columnNameIsAny(column, LATITUDE_NAMES))
    )
      return false;
    const name = normalizedName(column.id);
    if (name === "wkt" || name.endsWith("_wkt") || name === "geometry")
      return false;
    return !rows || hasUniqueKeys(column.id, rows);
  });
  const selected =
    available.find((column) => column.id === review?.key_column) ??
    available.find((column) => column.identity_hint === "natural_key") ??
    available.find((column) => column.identity_hint === "content_hash") ??
    available.find((column) => columnNameIsAny(column, KEY_COLUMN_NAMES)) ??
    available.find((column) =>
      [column.id, column.title].some((name) =>
        /_(id|key)$/.test(normalizedName(name)),
      ),
    ) ??
    available[0];
  return selected?.id ?? null;
}

function pickCoordinateColumn(
  columns: readonly PortTableColumn[],
  names: readonly string[],
  exactNames: readonly string[],
  taken: ReadonlySet<string>,
): PortTableColumn | undefined {
  const candidates = columns.filter(
    (column) =>
      isCoordinateColumn(column) &&
      !taken.has(column.id) &&
      columnNameIsAny(column, names),
  );
  return (
    candidates.find((column) => columnNameIsAny(column, exactNames)) ??
    candidates[0]
  );
}

function pickLabelColumn(
  columns: readonly PortTableColumn[],
  taken: ReadonlySet<string>,
): PortTableColumn | undefined {
  const texts = columns.filter(
    (column) =>
      isTextColumn(column) &&
      !taken.has(column.id) &&
      !columnNameIsAny(column, KEY_COLUMN_NAMES),
  );
  return (
    texts.find((column) => columnNameIsAny(column, LABEL_COLUMN_NAMES)) ??
    texts[0]
  );
}

/**
 * The column settings a decision queue still lacks, filled in from the table it
 * reads. Only blank fields are answered, and every answer is a column id, so a
 * person's own choice is never overwritten and never needs a title lookup. The
 * label avoids every column the key or the coordinates ended up on, because two
 * settings naming one column say nothing a run cannot do with one.
 */
export function suggestDecisionColumnPatch(
  columns: readonly PortTableColumn[],
  currentConfig: Readonly<Record<string, unknown>> = {},
  sampleRows?: ReviewSample,
  review?: ReviewHints,
): Record<string, string> {
  const patch: Record<string, string> = {};
  const named = new Set<string>();
  for (const field of [
    "key_column",
    "label_column",
    "lon_column",
    "lat_column",
  ]) {
    const value = currentConfig[field];
    if (typeof value === "string" && value.trim()) named.add(value.trim());
  }
  const used = new Set(named);
  const fill = (field: string, column: PortTableColumn | undefined) => {
    if (!isUnsetColumn(currentConfig[field]) || !column) return;
    patch[field] = column.id;
    used.add(column.id);
  };
  if (isUnsetColumn(currentConfig.key_column)) {
    const key = findSafeKeyColumn(
      columns.filter((column) => !named.has(column.id)),
      currentConfig.mode === "candidate_groups" ? undefined : sampleRows,
      review,
    );
    if (key) {
      patch.key_column = key;
      used.add(key);
    }
  }
  fill(
    "lon_column",
    pickCoordinateColumn(
      columns,
      LONGITUDE_NAMES,
      EXACT_LONGITUDE_NAMES,
      named,
    ),
  );
  fill(
    "lat_column",
    pickCoordinateColumn(columns, LATITUDE_NAMES, EXACT_LATITUDE_NAMES, named),
  );
  fill("label_column", pickLabelColumn(columns, used));
  return patch;
}
