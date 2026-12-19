import { describe, expect, it, vi } from "vitest";

import type { NodeRegistry } from "@/lib/api";
import {
  artifactViewersFromPresentation,
  presentationFromArtifactViewers,
  type GraphPresentation,
} from "../../artifacts/artifact-viewer";
import {
  applyGraphCommand,
  createGraphDraft,
  type AuthoredGraphDocument,
} from "../../authoring/graph-document";
import { savedGraphDirtiness } from "../../collaboration/saved-graph-dirtiness";
import {
  editableGraphPresentation,
  createGraphMembershipEdits,
} from "./graph-membership";

const registry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  plugins: [],
  nodes: [],
  artifact_types: [],
  artifact_conversions: [],
};
const canvas: AuthoredGraphDocument = {
  name: "Main",
  nodes: [
    {
      id: "normalize",
      kind: "call",
      operator_id: "spelling",
      operator_version: 1,
      input_plugs: [],
      artifact_type_bindings: [],
      position: { x: 240, y: 120 },
    },
  ],
  agents: [
    {
      id: "agent-1",
      name: "Archivist",
      instructions: "Check the spelling.",
      width: 360,
      height: 480,
      position: { x: 2020, y: 100 },
      tools: [],
      context: [],
    },
  ],
  edges: [],
  origins: [],
};
const frame = {
  id: "annotation-row",
  kind: "section" as const,
  position: { x: 0, y: 0 },
  layout: { width: 3200, height: 1600 },
  color: "#475569",
  title: "Read the sheet",
  text: "",
};
const legacy: GraphPresentation = {
  viewers: [
    {
      id: "artifact-viewer-name",
      position: { x: 960, y: 140 },
      title: "Transcription",
    },
  ],
  links: [
    {
      id: "artifact-viewer-edge-name",
      source_node_id: "normalize",
      source_port_name: "transcription",
      target_viewer_id: "artifact-viewer-name",
    },
  ],
  bindings: [],
  views: [],
  annotations: [
    frame,
    {
      ...frame,
      id: "annotation-check",
      layout: { width: 1800, height: 1200 },
      title: "Check names",
    },
    {
      ...frame,
      id: "annotation-note",
      kind: "text",
      position: { x: 600, y: 800 },
      layout: { width: 240, height: 120 },
      title: "",
      text: "Compare the 1864 edition.",
    },
  ],
};

const moved = {
  kind: "move_nodes" as const,
  positions: [{ node_id: "normalize", x: 5000, y: 120 }],
};

describe("opening an older canvas", () => {
  it("freezes overlapping sections locally, including notes, results and agents", () => {
    const checkpoint = structuredClone(legacy);
    expect(editableGraphPresentation(canvas, legacy, undefined)).toBe(legacy);
    const opened = editableGraphPresentation(canvas, legacy, registry);
    expect(
      opened.annotations.map((annotation) => annotation.member_ids),
    ).toEqual([
      ["agent-1"],
      ["normalize", "artifact-viewer-name", "annotation-note"],
      undefined,
    ]);
    expect(
      savedGraphDirtiness({
        document: canvas,
        presentation: opened,
        hasActiveGraph: true,
        hasUnsyncedRoomEdits: false,
        hasPendingRoomCommands: false,
        saving: false,
        openingGraphId: null,
        deletingGraphId: null,
      }).isDirty,
    ).toBe(false);
    const state = artifactViewersFromPresentation(opened);
    const saved = presentationFromArtifactViewers(state);
    expect(
      editableGraphPresentation(
        applyGraphCommand(canvas, moved),
        saved,
        registry,
      ),
    ).toBe(saved);
    expect(saved.annotations).toEqual(opened.annotations);
    expect(legacy).toStrictEqual(checkpoint);
  });

  it("honours explicit ownership and empty lists beside a legacy section", () => {
    const mixed = {
      ...legacy,
      annotations: [
        ...legacy.annotations,
        { ...frame, id: "annotation-picked", member_ids: ["normalize"] },
        { ...frame, id: "annotation-empty", member_ids: [] },
      ],
    };
    const opened = editableGraphPresentation(canvas, mixed, registry);
    expect(
      opened.annotations.map((annotation) => annotation.member_ids),
    ).toEqual([
      ["agent-1"],
      ["artifact-viewer-name", "annotation-note"],
      undefined,
      ["normalize"],
      [],
    ]);
  });

  it("removes orphan ids from the active presentation and the durable draft", () => {
    const opened = editableGraphPresentation(canvas, legacy, registry);
    const empty = { ...canvas, agents: [], nodes: [] };
    const withoutCards = {
      ...opened,
      viewers: [],
      annotations: opened.annotations.slice(0, 2),
    };
    const edited = editableGraphPresentation(empty, withoutCards, registry);
    expect(
      edited.annotations.map((annotation) => annotation.member_ids),
    ).toEqual([[], []]);
    const draft = createGraphDraft(empty, withoutCards);
    expect(draft.document.presentation?.annotations).toEqual(
      edited.annotations,
    );
    expect(draft.document.presentation?.links).toEqual([]);
    expect(opened.annotations[1]?.member_ids).toContain("normalize");
  });
});

function openForEditing() {
  const opened = editableGraphPresentation(canvas, legacy, registry);
  const state = artifactViewersFromPresentation(opened);
  const authoring = {
    submitLocal: vi.fn(),
    submitLocalTracked: vi.fn(async () => ({ kind: "noop" as const })),
  };
  const presentation = {
    submitReplace: vi.fn(),
    submitMove: vi.fn(),
    submitMoveAnnotations: vi.fn(),
  };
  const edits = createGraphMembershipEdits();
  edits.authoring.current = authoring;
  edits.presentation.current = presentation;
  edits.setPending(() => state);
  return { edits, authoring, presentation, state };
}

describe("persisting membership only on the first local edit", () => {
  it("saves inferred ids before a node drag, without writing on open or on later drags", () => {
    const { edits, authoring, presentation, state } = openForEditing();
    expect(presentation.submitReplace).not.toHaveBeenCalled();
    expect(authoring.submitLocal).not.toHaveBeenCalled();
    edits.graphEdits.current.submitLocal([moved], canvas);
    expect(presentation.submitReplace).toHaveBeenCalledWith(state);
    expect(presentation.submitReplace).toHaveBeenCalledBefore(
      authoring.submitLocal,
    );
    edits.graphEdits.current.submitLocal([moved], canvas);
    expect(authoring.submitLocal).toHaveBeenCalledTimes(2);
    expect(presentation.submitReplace).toHaveBeenCalledTimes(1);
  });

  it("preserves the receipt for a tracked edit", async () => {
    const { edits, authoring, presentation } = openForEditing();
    await expect(
      edits.graphEdits.current.submitLocalTracked?.([moved], canvas),
    ).resolves.toEqual({ kind: "noop" });
    expect(presentation.submitReplace).toHaveBeenCalledBefore(
      authoring.submitLocalTracked,
    );
  });

  it("persists once on a card or frame move and forwards subsequent moves", () => {
    const { edits, presentation } = openForEditing();
    edits.presentationEdits.current.submitMove([
      { viewer_id: "artifact-viewer-name", x: 10, y: 20 },
    ]);
    edits.presentationEdits.current.submitMoveAnnotations([
      { annotation_id: "annotation-row", x: 30, y: 40 },
    ]);
    expect(presentation.submitReplace).toHaveBeenCalledBefore(
      presentation.submitMove,
    );
    expect(presentation.submitReplace).toHaveBeenCalledTimes(1);
    expect(presentation.submitMoveAnnotations).toHaveBeenCalledOnce();
  });

  it("does not submit a second replacement after a full edit or when switching projects", () => {
    const { edits, presentation, state } = openForEditing();
    edits.presentationEdits.current.submitReplace(state);
    edits.graphEdits.current.submitLocal([moved], canvas);
    expect(presentation.submitReplace).toHaveBeenCalledTimes(1);
    edits.setPending(() => state);
    edits.setPending(null);
    edits.graphEdits.current.submitLocal([moved], canvas);
    expect(presentation.submitReplace).toHaveBeenCalledTimes(1);
  });
});
