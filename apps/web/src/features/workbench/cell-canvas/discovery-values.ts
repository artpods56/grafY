/**
 * The values a wire dropped from an input port can take besides a new node:
 * a new standalone artifact of the type the port takes, when that type is one
 * a person writes by hand, and the Library artifacts the port accepts as
 * they are or through a canonical conversion.
 *
 * Pure data: the discovery list draws these above its nodes, and the canvas
 * controller creates, places and attaches whichever one is picked.
 */
import type {
  ArtifactConversionSpec,
  ArtifactTypeKey,
  PlacedLibraryItem,
  Port,
} from "@/lib/api";

import {
  artifactDropPayload,
  resolveArtifactDrop,
  type ArtifactDropValue,
} from "../artifacts/artifact-drop";
import { artifactTypeKey } from "../artifacts/artifact-type-key";
import {
  formatArtifactTypeLabel,
  formatArtifactTypeTooltip,
  type ArtifactTypeCatalog,
} from "../artifacts/artifact-type-label";
import { SCHEMA_STARTERS } from "../artifacts/editors/schema-starters";
import { artifactDropGroups } from "../artifacts/side-panel/library-drag";
import { libraryFileDisplayName } from "../artifacts/side-panel/library-tree";

/**
 * Types a person writes by hand on the card, so a new one needs no source: a
 * typed value, or the fields of an Answer format.
 */
const AUTHORABLE_VALUE_TYPES: ReadonlySet<string> = new Set([
  "scalar.text@1",
  "scalar.integer@1",
  "scalar.number@1",
  "scalar.boolean@1",
  "json.schema@1",
]);

/** A new standalone artifact of the type the port takes. */
export interface DiscoveryNewValue {
  readonly kind: "new";
  /** The option's key in the list, unique beside node and Library keys. */
  readonly key: string;
  readonly artifactType: ArtifactTypeKey;
  /** `New Text value`: the catalog's name for the type, never its id. */
  readonly label: string;
  /** The full identity, for a tooltip. */
  readonly title: string;
}

/** A new artifact that is already filled in, as a place to start from. */
export interface DiscoveryStarterValue {
  readonly kind: "starter";
  readonly key: string;
  readonly artifactType: ArtifactTypeKey;
  readonly label: string;
  readonly title: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

/** A Library artifact the port accepts. */
export interface DiscoveryLibraryValue {
  readonly kind: "library";
  readonly key: string;
  readonly artifactId: string;
  /** The file's name as the Library lists it. */
  readonly label: string;
  /** The artifact's type, as the catalog names it. */
  readonly typeLabel: string;
  /** True when the port takes it only through a conversion. */
  readonly converted: boolean;
  readonly value: ArtifactDropValue;
}

export type DiscoveryValueOption =
  DiscoveryNewValue | DiscoveryStarterValue | DiscoveryLibraryValue;

/** What a wire dropped from one input port may take besides a node. */
export interface DiscoveryValues {
  readonly create: DiscoveryNewValue | null;
  readonly starters: readonly DiscoveryStarterValue[];
  readonly library: readonly DiscoveryLibraryValue[];
}

export const NO_DISCOVERY_VALUES: DiscoveryValues = {
  create: null,
  starters: [],
  library: [],
};

/** Whether `key` names a value option rather than a node. */
export function isDiscoveryValueKey(key: string): boolean {
  return key.startsWith("value:");
}

function newValueKey(type: ArtifactTypeKey): string {
  return `value:new:${artifactTypeKey(type)}`;
}

function libraryValueKey(artifactId: string): string {
  return `value:library:${artifactId}`;
}

/** Whether an origin of one artifact could fill `port`. */
function takesOneValue(port: Port): boolean {
  if (port.direction !== "input" || port.kind === "service") return false;
  const shapes = port.accepted_shapes ?? [port.shape];
  return shapes.includes("one") || port.shape === "one";
}

/**
 * The new standalone artifact `port` could take: one of its own type when
 * a person writes that type by hand and the port takes a single value.
 */
export function newValueForPort(
  port: Port,
  catalog: ArtifactTypeCatalog,
): DiscoveryNewValue | null {
  const type = port.artifact_type;
  if (!type || !takesOneValue(port)) return null;
  if (!AUTHORABLE_VALUE_TYPES.has(artifactTypeKey(type))) return null;
  return {
    kind: "new",
    key: newValueKey(type),
    artifactType: { id: type.id, schema_version: type.schema_version },
    label: `New ${formatArtifactTypeLabel(type, catalog)}`,
    title: `A new ${formatArtifactTypeTooltip(type)}, wired into this input`,
  };
}

/** The ready-made formats a port that takes a new Answer format can start from. */
function startersForNewValue(
  create: DiscoveryNewValue | null,
): DiscoveryStarterValue[] {
  if (!create || artifactTypeKey(create.artifactType) !== "json.schema@1")
    return [];
  return SCHEMA_STARTERS.map((starter) => ({
    kind: "starter",
    key: `value:starter:${starter.id}`,
    artifactType: create.artifactType,
    label: starter.label,
    title: "A ready-made Answer format you can change, wired into this input",
    payload: { value: starter.schemaText },
  }));
}

/**
 * The Library artifacts `port` accepts, one option each: those it takes as
 * they are first, then those it takes through a conversion, by name within
 * each.
 */
export function libraryValuesForPort(
  items: Iterable<PlacedLibraryItem>,
  port: Port,
  bindings: Readonly<Record<string, ArtifactTypeKey>>,
  conversions: readonly ArtifactConversionSpec[],
  catalog: ArtifactTypeCatalog,
): DiscoveryLibraryValue[] {
  if (port.direction !== "input" || port.kind === "service") return [];
  const options: DiscoveryLibraryValue[] = [];
  for (const item of items) {
    const value = artifactDropGroups([item])[0];
    if (!value) continue;
    const resolution = resolveArtifactDrop(
      artifactDropPayload(value),
      port,
      bindings,
      conversions,
    );
    if (!resolution) continue;
    options.push({
      kind: "library",
      key: libraryValueKey(item.artifact.artifact_id),
      artifactId: item.artifact.artifact_id,
      label: libraryFileDisplayName(item),
      typeLabel: formatArtifactTypeLabel(
        {
          id: item.artifact.artifact_type,
          schema_version: item.artifact.schema_version,
        },
        catalog,
      ),
      converted: resolution.conversionPath.length > 0,
      value,
    });
  }
  return options.sort(
    (left, right) =>
      Number(left.converted) - Number(right.converted) ||
      left.label.localeCompare(right.label),
  );
}

/** Everything a wire from `port` may take besides a node. */
export function discoveryValuesForPort(options: {
  port: Port;
  libraryItems: Iterable<PlacedLibraryItem>;
  bindings: Readonly<Record<string, ArtifactTypeKey>>;
  conversions: readonly ArtifactConversionSpec[];
  catalog: ArtifactTypeCatalog;
}): DiscoveryValues {
  const { port, libraryItems, bindings, conversions, catalog } = options;
  const create = newValueForPort(port, catalog);
  return {
    create,
    starters: startersForNewValue(create),
    library: libraryValuesForPort(
      libraryItems,
      port,
      bindings,
      conversions,
      catalog,
    ),
  };
}

/** The options the search query keeps, in the order the list draws them. */
export function filterDiscoveryValues(
  values: DiscoveryValues,
  query: string,
): DiscoveryValueOption[] {
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const matches = (text: string) => {
    const haystack = text.toLowerCase();
    return terms.every((term) => haystack.includes(term));
  };
  const options: DiscoveryValueOption[] = [];
  if (values.create && matches(`${values.create.label} create value`)) {
    options.push(values.create);
  }
  for (const option of values.starters) {
    if (matches(`${option.label} create answer format`)) options.push(option);
  }
  for (const option of values.library) {
    if (matches(`${option.label} ${option.typeLabel} library`)) {
      options.push(option);
    }
  }
  return options;
}
