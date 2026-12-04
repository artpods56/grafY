import type { ArtifactRef } from "@/lib/api";
import { t } from "@/lib/i18n";

import type { ItemMark, StripMarks } from "./checks-model";
import type { FailedSource, SourceLevel } from "./review-pairing";
import {
  filterCount,
  type ReviewAction,
  type ReviewFilter,
  type ReviewState,
} from "./review-reducer";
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
  /** The step's own reading, when a correction replaces it on screen. */
  readonly reading?: ArtifactRef | null;
  /** This item's correction, shown in place of the reading. */
  readonly correction?: {
    readonly ref: ArtifactRef;
    /** "Corrected by {name} · {when}", or "Corrected". */
    readonly label: string;
    /** The step read this item again after it was corrected (◐). */
    readonly newReading: boolean;
  } | null;
  readonly mark?: ItemMark | null;
}

/** What the output pane's Edit can do for this output (§8.2, §8.7). */
export interface ReviewEditing {
  /** Edit is offered (authorable type with an editor, not read-only). */
  readonly available: boolean;
  /** Why Edit is not offered or is disabled; null when it can be used. */
  readonly reason: string | null;
  /** Edit shows but cannot be used now (offline). */
  readonly disabled: boolean;
  /** A Corrections step already follows the output. */
  readonly hasStep: boolean;
  /** The step a first correction adds a Corrections step after. */
  readonly producerTitle: string;
  /** What the open editor started from (kept while it is open). */
  readonly base: ArtifactRef | null;
  /** Keeps the draft in memory (C-6) as the editor changes it. */
  readonly onDraft: (payload: Record<string, unknown>) => void;
}

/** The ways back from a correction (§8.3) and a conflict (§8.5). */
export interface ReviewCorrectionActions {
  readonly remove: () => void;
  readonly keep: () => void;
  readonly useNew: () => void;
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
  /** Checked marks and corrections on one strip entry. */
  readonly marksAt?: (index: number) => StripMarks | null;
  /** Corrections; absent where nothing can be corrected (the spike). */
  readonly editing?: ReviewEditing;
  readonly corrections?: ReviewCorrectionActions;
  /** Checked marks can be written. */
  readonly canCheck?: boolean;
  /** "2 corrections are for pages no longer in this list." [Remove them] */
  readonly orphans?: {
    readonly count: number;
    readonly remove: () => void;
  } | null;
}

const FILTER_LABELS = {
  all: "review.filter.all",
  notChecked: "review.filter.notChecked",
  corrected: "review.filter.corrected",
  failed: "review.filter.failed",
  newReading: "review.filter.newReading",
} as const satisfies Record<ReviewFilter, string>;

/**
 * The filters with their counts (§8.2 Header): All · Not checked ·
 * Corrected · Failed · New reading. Failed and New reading show only when
 * there is something in them; the mark filters only when marks can be read.
 */
export function reviewFilters(
  state: Pick<ReviewState, "count" | "failedCount" | "subsets" | "filter">,
  { marks = true }: { marks?: boolean } = {},
): { readonly value: ReviewFilter; readonly label: string }[] {
  const order: ReviewFilter[] = marks
    ? ["all", "notChecked", "corrected", "failed", "newReading"]
    : ["all", "failed"];
  return order
    .filter(
      (filter) =>
        filter === "all" ||
        filter === state.filter ||
        (filter !== "failed" && filter !== "newReading") ||
        filterCount(state, filter) > 0,
    )
    .map((filter) => ({
      value: filter,
      label:
        filter === "all"
          ? t(FILTER_LABELS.all)
          : t("review.filterCount", {
              filter: t(FILTER_LABELS[filter]),
              count: filterCount(state, filter),
            }),
    }));
}
