import type * as React from "react";

import type { PaneMenuItem } from "../../presentation/chrome-types";
import type { ReviewColumnContext } from "./column-order";

import type { ReviewCellAction, ReviewCellEdit } from "./review-cell-edit";

export type TableReviewRowStatus =
  "pending" | "proposed" | "handback" | "verified" | "rejected" | "auto";

export interface TableReviewRowOverlay {
  readonly key: string;
  readonly status: TableReviewRowStatus;
  readonly readOnlyColumns?: ReadonlyMap<string, string>;
  readonly isDirty: boolean;
  readonly hasNewData: boolean;
  readonly note: string | null;
  readonly effectiveValues: Readonly<Record<string, unknown>>;
  readonly fieldOverrides?: Readonly<Record<string, unknown>>;
  readonly editedColumnIds: ReadonlySet<string>;
}

export interface TableReviewOverlay {
  readonly canEdit: boolean;
  readonly editableColumnIds: ReadonlySet<string>;
  readonly coordinateColumnIds: ReadonlySet<string>;
  readonly activeRowIndex: number | null;
  /**
   * 0-based source row indices currently matching the review filter/search.
   * `null` shows all rows; `[]` renders the empty-filter state without an extra query.
   */
  readonly visibleRowIndices: readonly number[] | null;
  readonly rowBySourceIndex: ReadonlyMap<number, TableReviewRowOverlay>;
  readonly subHeader: React.ReactNode;
  /** The pane width from which `subHeader` folds into the pane header. */
  readonly subHeaderFoldWidth?: number;
  readonly extraHeaderTools?: React.ReactNode;
  /** Review settings for the pane's `⋯` menu, such as auto-advance. */
  readonly menuItems?: readonly PaneMenuItem[];
  readonly banners?: React.ReactNode;
  readonly emptyMessage?: string;
  readonly onShowAll?: () => void;
  readonly onSelectRow: (sourceRowIndex: number) => void;
  readonly cellEdit: ReviewCellEdit;
  readonly dispatchCell: (action: ReviewCellAction) => void;
  /**
   * Decision-step column roles and linked-map state, driving compare-first
   * default column ordering, hidden coordinates beside a map, and plain-text
   * `Match` labeling (#459).
   */
  readonly columnContext?: ReviewColumnContext;
}
