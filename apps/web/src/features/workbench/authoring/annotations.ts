import type { CanvasNote } from "@/lib/api";
import { createUuid } from "@/features/workbench/authoring/uuid";
import type { XYPosition } from "./types";

/**
 * The notes people write beside their steps, and the colors that notes and
 * Graph frames share. A frame has no layout of its own: `graph-frames.ts`.
 */

/** `#rrggbb` ink of a note, or of a Graph's frame and name. */
export type CanvasColor = string;

export const DEFAULT_CANVAS_COLOR = "#475569";

/** Curated swatches for the color popover (readable on the canvas). */
export const CANVAS_COLOR_SWATCHES: readonly CanvasColor[] = [
  "#475569",
  "#b45309",
  "#be123c",
  "#047857",
  "#0369a1",
  "#6d28d9",
  "#171717",
  "#78716c",
];

const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export function normalizeCanvasColor(
  value: string | null | undefined,
): CanvasColor {
  if (!value || !HEX_COLOR.test(value)) return DEFAULT_CANVAS_COLOR;
  return value.toLowerCase();
}

export interface NoteLayout {
  readonly width: number;
  readonly height: number;
}

export interface NoteNodeData {
  readonly layout: NoteLayout;
  readonly text: string;
  readonly color: CanvasColor;
}

/** One note as the canvas draws it. */
export interface NoteNode {
  readonly id: string;
  /** The Graph the note stands in, or null for a loose one. */
  readonly graphId?: string | null;
  readonly position: XYPosition;
  readonly selected?: boolean;
  readonly data: NoteNodeData;
}

export const DEFAULT_NOTE_LAYOUT: NoteLayout = { width: 240, height: 120 };

const LAYOUT_MIN = 24;
const LAYOUT_MAX = 16_384;
const TEXT_MAX = 8_000;

export function clampNoteLayout(layout: NoteLayout): NoteLayout {
  return {
    width: Math.min(LAYOUT_MAX, Math.max(LAYOUT_MIN, layout.width)),
    height: Math.min(LAYOUT_MAX, Math.max(LAYOUT_MIN, layout.height)),
  };
}

export function noteNodeFromCanvas(note: CanvasNote): NoteNode {
  return {
    id: note.id,
    graphId: note.graph_id ?? null,
    position: { x: note.position.x, y: note.position.y },
    data: {
      layout: clampNoteLayout(note.layout),
      text: note.text,
      color: normalizeCanvasColor(note.color),
    },
  };
}

export function canvasNoteFromNode(node: NoteNode): CanvasNote {
  return {
    id: node.id,
    graph_id: node.graphId ?? null,
    position: { x: node.position.x, y: node.position.y },
    layout: clampNoteLayout(node.data.layout),
    text: node.data.text.slice(0, TEXT_MAX),
    color: normalizeCanvasColor(node.data.color),
  };
}

export function createNoteNode(
  position: XYPosition,
  graphId: string | null = null,
  id = `annotation-${createUuid()}`,
): NoteNode {
  return {
    id,
    graphId,
    position,
    selected: true,
    data: {
      layout: DEFAULT_NOTE_LAYOUT,
      // Born empty, and opened for typing: a note is written where it lands.
      text: "",
      color: DEFAULT_CANVAS_COLOR,
    },
  };
}
