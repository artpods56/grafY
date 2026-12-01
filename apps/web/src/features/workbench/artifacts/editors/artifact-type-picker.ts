import type { ArtifactTypeSpec } from "@/lib/api";

import { formatArtifactTypeLabel } from "../artifact-type-label";

export type ArtifactTypePickerItem = Pick<ArtifactTypeSpec, "key" | "title"> & {
  readonly extensions?: readonly string[];
};

export type ArtifactTypeGroup<
  T extends ArtifactTypePickerItem = ArtifactTypePickerItem,
> = {
  readonly label: string;
  readonly types: readonly T[];
};

const GROUP_LABELS: Record<string, string> = {
  scalar: "Basic",
  gis: "GIS",
  json: "JSON",
  llm: "LLM",
  ocr: "OCR",
  pdf: "PDF",
  tiff: "TIFF",
};

export function artifactTypeGroupLabel(type: ArtifactTypePickerItem): string {
  const dotIndex = type.key.id.indexOf(".");
  if (dotIndex <= 0) return "Other";
  const prefix = type.key.id.slice(0, dotIndex).toLowerCase();
  const known = GROUP_LABELS[prefix];
  if (known) return known;
  return prefix.charAt(0).toUpperCase() + prefix.slice(1);
}

export function formatArtifactTypeExtensions(
  type: ArtifactTypePickerItem,
): string | null {
  const extensions = type.extensions;
  if (!extensions || extensions.length === 0) return null;
  return extensions.join(", ");
}

export function filterAndGroupArtifactTypes<T extends ArtifactTypePickerItem>(
  authorable: readonly T[],
  allTypes: readonly ArtifactTypeSpec[],
  query: string,
): readonly ArtifactTypeGroup<T>[] {
  const normalized = query.trim().toLowerCase();
  const buckets = new Map<string, T[]>();

  for (const type of authorable) {
    const groupLabel = artifactTypeGroupLabel(type);
    if (
      normalized.length > 0 &&
      !matchesQuery(type, allTypes, groupLabel, normalized)
    ) {
      continue;
    }
    const bucket = buckets.get(groupLabel);
    if (bucket) {
      bucket.push(type);
    } else {
      buckets.set(groupLabel, [type]);
    }
  }

  const groups: ArtifactTypeGroup<T>[] = [];
  for (const [label, types] of buckets) {
    types.sort((a, b) =>
      formatArtifactTypeLabel(a.key, allTypes).localeCompare(
        formatArtifactTypeLabel(b.key, allTypes),
      ),
    );
    groups.push({ label, types });
  }

  groups.sort((a, b) => {
    if (a.label === "Basic" && b.label !== "Basic") return -1;
    if (b.label === "Basic" && a.label !== "Basic") return 1;
    if (a.label === "Other" && b.label !== "Other") return 1;
    if (b.label === "Other" && a.label !== "Other") return -1;
    return a.label.localeCompare(b.label);
  });

  return groups;
}

function matchesQuery(
  type: ArtifactTypePickerItem,
  allTypes: readonly ArtifactTypeSpec[],
  groupLabel: string,
  normalizedQuery: string,
): boolean {
  if (
    formatArtifactTypeLabel(type.key, allTypes)
      .toLowerCase()
      .includes(normalizedQuery)
  ) {
    return true;
  }
  if (type.key.id.toLowerCase().includes(normalizedQuery)) {
    return true;
  }
  if (groupLabel.toLowerCase().includes(normalizedQuery)) {
    return true;
  }
  const extensions = type.extensions;
  if (!extensions) return false;
  for (const ext of extensions) {
    if (ext.toLowerCase().includes(normalizedQuery)) return true;
  }
  return false;
}
