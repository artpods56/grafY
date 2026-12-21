import type {
  ArtifactLineageIncoming,
  ArtifactLineageSelection,
} from "../../artifacts/artifact-interactions";

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** `1 row`, `2 features`, `1 region`, or `Linked` when no count applies. */
export function incomingLineageBadge(
  incoming: ArtifactLineageIncoming,
): string {
  if (incoming.rowIndices.length > 0) {
    return plural(incoming.rowIndices.length, "row", "rows");
  }
  if (incoming.featureMatches.length > 0) {
    return plural(incoming.featureMatches.length, "feature", "features");
  }
  if (incoming.regionIndices.length > 0) {
    return plural(incoming.regionIndices.length, "region", "regions");
  }
  if (incoming.pageMatches?.length) {
    const count = new Set(incoming.pageMatches.map((match) => match.artifactId))
      .size;
    return plural(count, "item", "items");
  }
  return "Linked";
}

const SELECTION_WORDS: Readonly<Record<string, readonly [string, string]>> = {
  row: ["row", "rows"],
  feature: ["feature", "features"],
  region: ["region", "regions"],
  page: ["page", "pages"],
};

/** `1 row`, `2 features`, or `3 items` for a mixed or generic selection. */
export function selectionLineageBadge(
  selection: ArtifactLineageSelection,
): string {
  const count = selection.items.length;
  const kinds = new Set(selection.items.map((item) => item.kind));
  const [kind] = [...kinds];
  const words = kinds.size === 1 && kind ? SELECTION_WORDS[kind] : undefined;
  return words
    ? plural(count, words[0], words[1])
    : plural(count, "item", "items");
}
