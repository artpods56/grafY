import type { ArtifactPreviewKind } from "@/lib/api";
import { t } from "@/lib/i18n";

/** What Review calls one entry of a list (§8.2). */
export type ReviewUnit = "page" | "item";

const PAGE_KINDS: ReadonlySet<string> = new Set(["image", "tiff", "pdf"]);

/**
 * "Pages" when the source items are page images or PDF pages, otherwise
 * "items" (§8.2, one helper). `previewKind` is the catalog's preview kind of
 * the source items, or of the output itself when it has no source; null
 * (unknown) reads as items.
 */
export function unitFor(
  previewKind: ArtifactPreviewKind | string | null | undefined,
): ReviewUnit {
  return previewKind && PAGE_KINDS.has(previewKind) ? "page" : "item";
}

/** "Page" or "Item", as the pager and the strip word it. */
export function unitLabel(unit: ReviewUnit): string {
  return unit === "page" ? t("review.unit.page") : t("review.unit.item");
}
