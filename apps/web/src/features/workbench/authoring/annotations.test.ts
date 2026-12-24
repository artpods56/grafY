import { describe, expect, it } from "vitest";

import {
  ANNOTATION_NODE_TYPE,
  ANNOTATION_Z_INDEX,
  DEFAULT_ANNOTATION_COLOR,
  annotationsFromPresentation,
  createAnnotationNode,
  normalizeAnnotationColor,
  serializeAnnotations,
} from "./annotations";

describe("canvas annotations", () => {
  it("round-trips notes, sections and shapes", () => {
    const text = createAnnotationNode(
      "text",
      { x: 12, y: 34 },
      "annotation-text",
    );
    const section = createAnnotationNode(
      "section",
      { x: 0, y: 0 },
      "annotation-section",
    );
    // A note is born empty and a section unnamed: both are written in place.
    expect(text.data.text).toBe("");
    expect(section.data.title).toBe("");
    const written = {
      ...section,
      data: { ...section.data, title: "Page ingestion" },
    };
    const serialized = serializeAnnotations([text, written]);
    expect(serialized).toEqual([
      {
        id: "annotation-text",
        kind: "text",
        position: { x: 12, y: 34 },
        layout: { width: 240, height: 120 },
        text: "",
        title: "",
        color: DEFAULT_ANNOTATION_COLOR,
        member_ids: [],
      },
      {
        id: "annotation-section",
        kind: "section",
        position: { x: 0, y: 0 },
        layout: { width: 640, height: 400 },
        text: "",
        title: "Page ingestion",
        color: DEFAULT_ANNOTATION_COLOR,
        member_ids: [],
      },
    ]);

    const hydrated = annotationsFromPresentation({ annotations: serialized });
    expect(hydrated.map(({ id, data }) => [id, data.kind, data.title])).toEqual(
      [
        ["annotation-text", "text", ""],
        ["annotation-section", "section", "Page ingestion"],
      ],
    );
    expect(hydrated[0]).toEqual({
      id: "annotation-text",
      type: ANNOTATION_NODE_TYPE,
      position: { x: 12, y: 34 },
      zIndex: ANNOTATION_Z_INDEX,
      data: {
        kind: "text",
        layout: { width: 240, height: 120 },
        text: "",
        title: "",
        color: DEFAULT_ANNOTATION_COLOR,
      },
    });
  });

  it("round-trips the explicit members of empty and populated graphs", () => {
    const frame = {
      id: "annotation-empty",
      kind: "section" as const,
      layout: { width: 640, height: 400 },
      position: { x: 0, y: 0 },
      text: "",
      title: "Page ingestion",
      color: DEFAULT_ANNOTATION_COLOR,
      member_ids: [],
    };
    const annotations = [
      frame,
      {
        ...frame,
        id: "annotation-full",
        member_ids: ["ocr", "annotation-note"],
      },
    ];
    const hydrated = annotationsFromPresentation({ annotations });
    expect(hydrated.map((node) => node.data.memberIds)).toEqual([
      [],
      ["ocr", "annotation-note"],
    ]);
    expect(serializeAnnotations(hydrated)).toStrictEqual(annotations);
  });

  it("keeps words and members only on the kind that carries them", () => {
    const section = createAnnotationNode(
      "section",
      { x: 0, y: 0 },
      "annotation-s",
    );
    const note = createAnnotationNode("text", { x: 0, y: 0 }, "annotation-n");
    const [serializedSection, serializedNote] = serializeAnnotations([
      { ...section, data: { ...section.data, text: "stray", title: "Named" } },
      {
        ...note,
        data: {
          ...note.data,
          text: "Body",
          title: "stray",
          memberIds: ["stray"],
        },
      },
    ]);
    expect(serializedSection).toMatchObject({ text: "", title: "Named" });
    expect(serializedNote).toMatchObject({
      text: "Body",
      title: "",
      member_ids: [],
    });
  });

  it("keeps selected annotations under default workflow node z-index", () => {
    // React Flow adds SELECTED_NODE_Z (1000) when elevateNodesOnSelect is on.
    expect(ANNOTATION_Z_INDEX + 1000).toBeLessThan(0);
  });

  it("normalizes hex colors and rejects anything else", () => {
    expect(normalizeAnnotationColor("#b45309")).toBe("#b45309");
    expect(normalizeAnnotationColor("#AbCDeF")).toBe("#abcdef");
    expect(normalizeAnnotationColor("amber")).toBe(DEFAULT_ANNOTATION_COLOR);
    expect(normalizeAnnotationColor("nope")).toBe(DEFAULT_ANNOTATION_COLOR);
  });
});
