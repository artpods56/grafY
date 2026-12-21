import type { AnnotationLayout } from "../../authoring/annotations";
import type {
  SavedNodeLayout,
  WorkflowNodeLayout,
} from "../../authoring/node-layout";

/** A rank is a column in Flow and a row in Vertical. All lengths are cells. */
export type CellCleanupAlgorithm = "flow" | "compact" | "vertical" | "lanes";

export interface LayoutSettings {
  readonly algorithm: CellCleanupAlgorithm;
  /** Gutter between ranks. Compact reclaims up to two cells on quiet seams. */
  readonly columnGapCells: number;
  /** Separation between sibling branches on the cross axis. */
  readonly laneGapCells: number;
  /** Separation between a step and the provider tucked against it. */
  readonly stackGapCells: number;
  readonly experimentGapCells: number;
  readonly tuckProviders: boolean;
  readonly alignPorts: boolean;
}

export type CellCleanupCardSizePreset = "compact" | "default" | "roomy";

export interface CellCleanupParams extends LayoutSettings {
  /** Resize cards to canonical type-based dimensions before positioning. */
  readonly resizeCards: boolean;
  /** Canonical card size scale when `resizeCards` is enabled. */
  readonly cardSize: CellCleanupCardSizePreset;
  /** Keep same-type artifacts beside their wired comparison partner. */
  readonly keepCompanions: boolean;
  /** Clear manual wire route offsets on in-scope edges. */
  readonly clearRouteOffsets: boolean;
}

/** Every pre-cleanup value the plan overwrites, keyed by the card that held it. */
export interface CellCleanupUndoSnapshot {
  readonly nodeSnapshots: ReadonlyMap<
    string,
    {
      readonly position: { readonly x: number; readonly y: number };
      readonly layout: SavedNodeLayout | null;
    }
  >;
  readonly edgeRouteOffsets: ReadonlyMap<
    string,
    { readonly x: number; readonly y: number } | null
  >;
  readonly agentSnapshots: ReadonlyMap<
    string,
    {
      readonly position: { readonly x: number; readonly y: number };
      readonly width: number;
      readonly height: number;
    }
  >;
  readonly viewerSnapshots: ReadonlyMap<
    string,
    {
      readonly position: { readonly x: number; readonly y: number };
      readonly layout: WorkflowNodeLayout | null;
    }
  >;
  readonly viewerEdgeRouteOffsets: ReadonlyMap<
    string,
    { readonly x: number; readonly y: number } | undefined
  >;
  readonly annotationSnapshots: ReadonlyMap<
    string,
    {
      readonly position: { readonly x: number; readonly y: number };
      readonly layout: AnnotationLayout;
    }
  >;
}

/**
 * 100px of column gutter: the two port cells the router needs on the way out of
 * a card plus two routing tracks, so a pipe leaves into ground no other card
 * occupies and never has to dive below layer 0.
 */
const COL_GUTTER_CELLS = 4;
/** 50px between cards stacked in one cell: a scan and the reader tucked under it. */
const STACK_GAP_CELLS = 2;
/** 50px between sibling lanes: clears a card's floating title and its merge seam. */
const LANE_GAP_CELLS = 2;
/** 125px between unrelated experiments — enough air to read as a new paragraph. */
const EXPERIMENT_GAP_CELLS = 5;

export const DEFAULT_CELL_CLEANUP_PARAMS: CellCleanupParams = {
  algorithm: "flow",
  resizeCards: true,
  cardSize: "default",
  columnGapCells: COL_GUTTER_CELLS,
  laneGapCells: LANE_GAP_CELLS,
  stackGapCells: STACK_GAP_CELLS,
  experimentGapCells: EXPERIMENT_GAP_CELLS,
  tuckProviders: true,
  alignPorts: true,
  keepCompanions: true,
  clearRouteOffsets: true,
};
