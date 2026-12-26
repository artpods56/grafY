import { describe, expect, it } from "vitest";

import {
  authoredGraphDocument,
  emptyCanvasDocument,
} from "../authoring/graph-document";
import { NEW_GRAPH_NAME, savedGraphDirtiness } from "./saved-graph-dirtiness";

type Input = Parameters<typeof savedGraphDirtiness>[0];

const blank = authoredGraphDocument({
  name: NEW_GRAPH_NAME,
  document: emptyCanvasDocument(),
});

function decisions(overrides: Partial<Input> = {}) {
  return savedGraphDirtiness({
    document: blank,
    hasActiveGraph: false,
    hasUnsyncedRoomEdits: false,
    hasPendingRoomCommands: false,
    saving: false,
    openingGraphId: null,
    deletingGraphId: null,
    ...overrides,
  });
}

describe("savedGraphDirtiness", () => {
  const authored = { ...blank, name: "Authored" };

  it("treats a blank draft as clean", () => {
    expect(decisions()).toEqual({
      hasUnsavedDraft: false,
      isDirty: false,
      workAtRisk: false,
      persistenceOperationBusy: false,
    });
  });

  it("marks an authored draft at risk", () => {
    expect(decisions({ document: authored })).toMatchObject({
      hasUnsavedDraft: true,
      isDirty: true,
      workAtRisk: true,
    });
  });

  it("marks a draft that holds only a note", () => {
    const result = decisions({
      document: {
        ...blank,
        notes: [
          {
            id: "annotation-1",
            graph_id: null,
            text: "Note",
            color: "#475569",
            position: { x: 0, y: 0 },
            layout: { width: 240, height: 160 },
          },
        ],
      },
    });

    expect(result.isDirty).toBe(true);
  });

  it("marks a draft that holds only an empty Graph", () => {
    const result = decisions({
      document: {
        ...blank,
        graphs: [{ id: "graph-1", name: "Graph 1", color: "#475569" }],
      },
    });

    expect(result.isDirty).toBe(true);
  });

  it.each([
    { pending: false, unsynced: false, atRisk: false },
    { pending: true, unsynced: false, atRisk: true },
    { pending: false, unsynced: true, atRisk: true },
  ])(
    "uses room sync state for a Project ($pending, $unsynced)",
    ({ pending, unsynced, atRisk }) => {
      expect(
        decisions({
          document: authored,
          hasActiveGraph: true,
          hasUnsyncedRoomEdits: unsynced,
          hasPendingRoomCommands: pending,
        }),
      ).toMatchObject({ isDirty: atRisk, workAtRisk: atRisk });
    },
  );

  it.each([
    { saving: true },
    { openingGraphId: "open" },
    { deletingGraphId: "delete" },
  ])(
    "reports persistence operations independently of unsaved edits",
    (overrides) => {
      expect(decisions(overrides)).toMatchObject({
        workAtRisk: false,
        persistenceOperationBusy: true,
      });
    },
  );
});
