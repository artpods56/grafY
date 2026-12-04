import type { ArtifactRef } from "@/lib/api";
import { t } from "@/lib/i18n";

import type { FailedSource, SourceLevel } from "./review-pairing";
import type { ReviewAction, ReviewFilter, ReviewState } from "./review-reducer";
import type { ReviewableOutput } from "./reviewable";
import type { ReviewUnit } from "./unit-for";

/** What the panes show for one entry of the current filter. */
export interface ReviewEntry {
  /** The output's item; null under Failed (a failed page has no reading). */
  readonly output: ArtifactRef | null;
  /** Its source at the chosen level; null when there is none. */
  readonly source: ArtifactRef | null;
  /** The source is proven to be this item's, not paged alongside. */
  readonly sourceAligned: boolean;
  /** Under Failed: the failed source and why. */
  readonly failure: FailedSource | null;
}

export interface ReviewAct {
  readonly label: string;
  readonly onClick: () => void;
}

/** A line over the panes (§8.7). */
export interface ReviewBanner {
  readonly kind: "outOfDate" | "running" | "failed";
  readonly text: string;
  readonly action?: ReviewAct;
}

/**
 * Everything the reader draws, as `useReviewSession` derives it from the
 * session, and as the sandbox spike builds it from fixtures. ReviewMode only
 * renders this and dispatches.
 */
export interface ReviewView {
  readonly workspaceId: string;
  readonly state: ReviewState;
  readonly dispatch: (action: ReviewAction) => void;
  readonly stepTitle: string;
  readonly outputTitle: string;
  /** The Graph's reviewable outputs, for the output picker. */
  readonly outputs: readonly ReviewableOutput[];
  readonly current: { readonly nodeId: string; readonly port: string } | null;
  readonly onPickOutput: (output: ReviewableOutput) => void;
  readonly unit: ReviewUnit;
  /** Upstream levels Source ▾ offers, nearest first. */
  readonly levels: readonly SourceLevel[];
  readonly sourceLevel: string | null;
  readonly onPickSource: (key: string) => void;
  readonly entryAt: (index: number) => ReviewEntry;
  readonly previewKindOf: (ref: ArtifactRef) => string | null;
  /** A small picture of an entry for the pages strip; null draws its number. */
  readonly thumbnailOf: (index: number) => string | null;
  readonly banner: ReviewBanner | null;
  /** Shown instead of the reader: nothing to review, nothing made yet. */
  readonly empty: { readonly text: string; readonly action?: ReviewAct } | null;
  readonly onShowOnCanvas?: () => void;
}

/** The filters 14a offers, with their counts. Checks add more in 14b. */
export function reviewFilters(
  state: Pick<ReviewState, "count" | "failedCount">,
): { readonly value: ReviewFilter; readonly label: string }[] {
  const filters: { value: ReviewFilter; label: string }[] = [
    { value: "all", label: t("review.filter.all") },
  ];
  if (state.failedCount > 0) {
    filters.push({
      value: "failed",
      label: t("review.filterCount", {
        filter: t("review.filter.failed"),
        count: state.failedCount,
      }),
    });
  }
  return filters;
}
