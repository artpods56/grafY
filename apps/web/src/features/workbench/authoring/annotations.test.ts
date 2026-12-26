import { describe, expect, it } from "vitest";

import type { CanvasNote } from "@/lib/api";

import {
  canvasNoteFromNode,
  createNoteNode,
  DEFAULT_CANVAS_COLOR,
  noteNodeFromCanvas,
  normalizeCanvasColor,
} from "./annotations";

describe("canvas notes", () => {
  it("is born empty, selected and in the Graph it was dropped on", () => {
    const note = createNoteNode({ x: 12, y: 34 }, "flow", "annotation-a");

    expect(note).toEqual({
      id: "annotation-a",
      graphId: "flow",
      position: { x: 12, y: 34 },
      selected: true,
      data: {
        layout: { width: 240, height: 120 },
        text: "",
        color: DEFAULT_CANVAS_COLOR,
      },
    });
  });

  it("round-trips a saved note", () => {
    const saved: CanvasNote = {
      id: "annotation-a",
      graph_id: "flow",
      position: { x: 12, y: 34 },
      layout: { width: 300, height: 90 },
      text: "Check the 1901 sheet",
      color: "#b45309",
    };

    const written = canvasNoteFromNode(noteNodeFromCanvas(saved));

    expect(written).toEqual(saved);
  });

  it("keeps a note inside the size and length the server accepts", () => {
    const note = createNoteNode({ x: 0, y: 0 }, null, "annotation-a");

    const written = canvasNoteFromNode({
      ...note,
      data: {
        ...note.data,
        layout: { width: 1, height: 99_999 },
        text: "x".repeat(8_001),
      },
    });

    expect(written.layout).toEqual({ width: 24, height: 16_384 });
    expect(written.text).toHaveLength(8_000);
  });

  it.each([
    ["#b45309", "#b45309"],
    ["#AbCDeF", "#abcdef"],
    ["amber", DEFAULT_CANVAS_COLOR],
    [null, DEFAULT_CANVAS_COLOR],
  ])("reads the color %s as %s", (color, normalized) => {
    expect(normalizeCanvasColor(color)).toBe(normalized);
  });
});
