import type { CanvasPoint } from "@/lib/api";

import type { NoteLayout } from "../../authoring/annotations";
import type { SavedNodeLayout } from "../../authoring/node-layout";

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
  /** Separation between unrelated flows. Frames never come closer than 150px. */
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

interface PlaceAndSize<Layout> {
  readonly position: CanvasPoint;
  readonly layout: Layout;
}

/** Every pre-cleanup value the plan overwrites, by the id of what held it. */
export interface CellCleanupUndoSnapshot {
  readonly nodes: ReadonlyMap<string, PlaceAndSize<SavedNodeLayout | null>>;
  readonly cards: ReadonlyMap<string, PlaceAndSize<SavedNodeLayout | null>>;
  readonly notes: ReadonlyMap<string, PlaceAndSize<NoteLayout>>;
  /** Hand-made bends of the wires between steps, by edge id. */
  readonly edgeRouteOffsets: ReadonlyMap<string, CanvasPoint | null>;
  /** Hand-made bends of the lines into a card, by card id. */
  readonly cardRouteOffsets: ReadonlyMap<string, CanvasPoint | null>;
  /** Corners of empty frames, by Graph id. */
  readonly emptyGraphs: ReadonlyMap<string, CanvasPoint>;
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
