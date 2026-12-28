/**
 * What the split chooser offers (ADR 0031): the artifacts the backend says are
 * related to the pane that was split, the Graph steps that can run on it, and
 * every other output, card and step to browse. This module imports no React,
 * DOM, or fetch.
 */

import type { RelatedLineageArtifact } from "@/lib/api";

import type { MatchedGraphTool } from "../../artifacts/presentation/selection-tools";

import {
  PANE_SOURCE_GROUPS,
  samePaneSource,
  type PaneSourceGroup,
  type PaneSourceOption,
} from "./pane-source-options";
import type { PaneSource } from "./stage-types";

export interface SplitChooserRelatedItem {
  readonly id: string;
  readonly option: PaneSourceOption;
  readonly artifactId: string;
  readonly relationship: "downstream" | "upstream" | "sibling" | "linked";
  readonly hops: number;
  readonly hasRecordLineage: boolean;
  readonly roles: readonly string[];
  readonly alreadyOpen: boolean;
  /** Human-readable relationship badge, e.g. "Linked · Downstream", "Linked · Source · reference", "Downstream". */
  readonly relationLabel: string;
}

export interface SplitChooserToolItem {
  readonly id: string;
  readonly tool: MatchedGraphTool;
  readonly title: string;
  readonly hint: string | null;
}

export interface SplitChooserBrowseItem {
  readonly option: PaneSourceOption;
  readonly alreadyOpen: boolean;
}

export interface SplitChooserBrowseGroup {
  readonly id: PaneSourceGroup;
  readonly label: string;
  readonly items: readonly SplitChooserBrowseItem[];
}

export interface SplitChooserSections {
  readonly related: readonly SplitChooserRelatedItem[];
  readonly tools: readonly SplitChooserToolItem[];
  readonly browse: readonly SplitChooserBrowseGroup[];
  readonly totalMatchCount: number;
}

export interface SplitChooserInput {
  readonly originSource: PaneSource | null;
  readonly originArtifactId: string | null;
  /** From `POST /artifacts/lineage/related`, in the backend's ranked order. */
  readonly relatedArtifacts: readonly RelatedLineageArtifact[];
  readonly options: readonly PaneSourceOption[];
  readonly openSources: readonly PaneSource[];
  readonly artifactIdForOption: (option: PaneSourceOption) => string | null;
  readonly matchingTools: readonly MatchedGraphTool[];
  readonly query: string;
  /**
   * Whether an option is a technical intermediate (a `sequence.collect`
   * step's output, say) beyond what its artifact type already says.
   */
  readonly isPlumbingOption?: (option: PaneSourceOption) => boolean;
}

/** Artifact types a person reads directly: they lead the related list. */
const PRIMARY_ARTIFACT_TYPES: ReadonlySet<string> = new Set([
  "table.data",
  "geo.map_document",
]);

/** Intermediates on the way to a map: they trail the related list. */
const PLUMBING_ARTIFACT_TYPES: ReadonlySet<string> = new Set(["geo.map_layer"]);

/**
 * 0 for what a person opens (cards, tables, composed maps), 2 for plumbing,
 * 1 for the rest. Sorting by tier is stable, so the backend's rank still
 * orders each tier.
 */
function relatedTier(
  item: SplitChooserRelatedItem,
  artifactType: string,
  isPlumbingOption: ((option: PaneSourceOption) => boolean) | undefined,
): number {
  if (
    PLUMBING_ARTIFACT_TYPES.has(artifactType) ||
    isPlumbingOption?.(item.option)
  ) {
    return 2;
  }
  if (
    item.option.group === "cards" ||
    PRIMARY_ARTIFACT_TYPES.has(artifactType)
  ) {
    return 0;
  }
  return 1;
}

/**
 * Past this many browse rows the catalog folds behind a toggle while related
 * suggestions are on screen, so the suggestions are what a person reads first.
 */
export const BROWSE_COLLAPSE_THRESHOLD = 6;

const DIRECTION_WORDS: Readonly<
  Record<SplitChooserRelatedItem["relationship"], string>
> = {
  downstream: "Downstream",
  upstream: "Source",
  sibling: "Related",
  linked: "Linked",
};

/** A role as the badge says it: the records a person reads, in the plural. */
const ROLE_WORDS: Readonly<Record<string, string>> = {
  reference: "reference",
  candidate: "candidates",
  decision: "decisions",
};

/**
 * The badge for one related artifact. "Linked" is a promise that selecting an
 * item here selects its items there, so it is said only when record lineage
 * backs it; an artifact-only relation is named by its direction alone.
 */
export function relationLabelFor(rel: RelatedLineageArtifact): string {
  const relationship = rel.relationship;
  const direction = DIRECTION_WORDS[relationship];
  const base =
    relationship === "linked"
      ? rel.has_record_lineage
        ? "Linked"
        : "Related"
      : rel.has_record_lineage
        ? `Linked · ${direction}`
        : direction;
  const role = rel.roles?.[0];
  if (!role) return base;
  return `${base} · ${ROLE_WORDS[role] ?? role}`;
}

function textMatcher(query: string) {
  const needle = query.trim().toLowerCase();
  return (...fields: readonly (string | null | undefined)[]): boolean => {
    if (needle === "") return true;
    for (const field of fields) {
      if (field && field.toLowerCase().includes(needle)) return true;
    }
    return false;
  };
}

/** Rows that draw an artifact: never a step's settings or a decision queue. */
function drawsArtifact(option: PaneSourceOption): boolean {
  return option.group === "cards" || option.group === "outputs";
}

/**
 * The one row that stands for an artifact. A card wins over the output it
 * shows, because the card carries the title its author gave it.
 */
function representativeOption(
  candidates: readonly PaneSourceOption[],
): PaneSourceOption | null {
  const card = candidates.find((option) => option.group === "cards");
  if (card) return card;
  return candidates.find((option) => option.group === "outputs") ?? null;
}

export function buildSplitChooserSections(
  input: SplitChooserInput,
): SplitChooserSections {
  const matches = textMatcher(input.query);
  const isOpen = (option: PaneSourceOption) =>
    input.openSources.some((source) => samePaneSource(source, option.source));

  const relatedIds = new Set<string>();
  const ranked: {
    readonly item: SplitChooserRelatedItem;
    readonly tier: number;
  }[] = [];
  for (const rel of input.relatedArtifacts) {
    if (rel.artifact_id === input.originArtifactId) continue;
    const candidates = input.options.filter(
      (option) =>
        drawsArtifact(option) &&
        !relatedIds.has(option.id) &&
        !samePaneSource(option.source, input.originSource) &&
        input.artifactIdForOption(option) === rel.artifact_id,
    );
    const option = representativeOption(candidates);
    if (!option) continue;
    relatedIds.add(option.id);
    const relationLabel = relationLabelFor(rel);
    if (!matches(option.label, option.detail, relationLabel)) continue;
    const item: SplitChooserRelatedItem = {
      id: option.id,
      option,
      artifactId: rel.artifact_id,
      relationship: rel.relationship,
      hops: rel.hops,
      hasRecordLineage: rel.has_record_lineage,
      roles: rel.roles ?? [],
      alreadyOpen: isOpen(option),
      relationLabel,
    };
    ranked.push({
      item,
      tier: relatedTier(item, rel.artifact_type, input.isPlumbingOption),
    });
  }
  const related = ranked
    .map((entry, index) => ({ ...entry, index }))
    .sort((left, right) => left.tier - right.tier || left.index - right.index)
    .map((entry) => entry.item);

  const tools: SplitChooserToolItem[] = [];
  for (const tool of input.matchingTools) {
    if (!matches(tool.title, tool.engineLabel, tool.operatorId)) continue;
    tools.push({
      id: `tool:${tool.toolKey ?? tool.nodeId}`,
      tool,
      title: tool.title,
      hint: tool.engineLabel,
    });
  }

  const browse: SplitChooserBrowseGroup[] = [];
  for (const group of PANE_SOURCE_GROUPS) {
    const items: SplitChooserBrowseItem[] = [];
    for (const option of input.options) {
      if (option.group !== group.id || relatedIds.has(option.id)) continue;
      if (!matches(option.label, option.detail)) continue;
      items.push({ option, alreadyOpen: isOpen(option) });
    }
    if (items.length > 0) browse.push({ ...group, items });
  }

  return {
    related,
    tools,
    browse,
    totalMatchCount: related.length + tools.length + browseItemCount(browse),
  };
}

export function browseItemCount(
  browse: readonly SplitChooserBrowseGroup[],
): number {
  let count = 0;
  for (const group of browse) count += group.items.length;
  return count;
}

/**
 * Whether the catalog starts folded: only while nothing is typed, related
 * suggestions lead, and the catalog is long enough to bury them.
 */
export function browseStartsCollapsed(
  sections: SplitChooserSections,
  query: string,
): boolean {
  return (
    query.trim() === "" &&
    sections.related.length > 0 &&
    browseItemCount(sections.browse) > BROWSE_COLLAPSE_THRESHOLD
  );
}

/** One row the keyboard can land on, in the order the chooser draws them. */
export type SplitChooserEntry =
  | { readonly kind: "related"; readonly item: SplitChooserRelatedItem }
  | { readonly kind: "tool"; readonly item: SplitChooserToolItem }
  | { readonly kind: "browse-toggle"; readonly count: number }
  | { readonly kind: "browse"; readonly item: SplitChooserBrowseItem };

export function splitChooserEntryId(entry: SplitChooserEntry): string {
  switch (entry.kind) {
    case "related":
    case "tool":
      return entry.item.id;
    case "browse-toggle":
      return "browse-toggle";
    case "browse":
      return `browse:${entry.item.option.id}`;
    default: {
      const exhaustive: never = entry;
      return exhaustive;
    }
  }
}

/**
 * The rows arrow keys walk through. A folded catalog is one toggle row; an
 * open one lists every browse row.
 */
export function splitChooserEntries(
  sections: SplitChooserSections,
  browseExpanded: boolean,
): SplitChooserEntry[] {
  const entries: SplitChooserEntry[] = [];
  for (const item of sections.related) entries.push({ kind: "related", item });
  for (const item of sections.tools) entries.push({ kind: "tool", item });
  if (!browseExpanded) {
    const count = browseItemCount(sections.browse);
    if (count > 0) entries.push({ kind: "browse-toggle", count });
    return entries;
  }
  for (const group of sections.browse) {
    for (const item of group.items) entries.push({ kind: "browse", item });
  }
  return entries;
}

/** The next highlighted row for an arrow key, wrapping at both ends. */
export function moveSplitChooserHighlight(
  current: number,
  delta: 1 | -1,
  count: number,
): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return delta === 1 ? 0 : count - 1;
  return (current + delta + count) % count;
}
