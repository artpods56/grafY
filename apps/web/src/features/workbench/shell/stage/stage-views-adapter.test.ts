import { describe, expect, it } from "vitest";

import type { PaneSourceOption } from "./pane-source-options";
import {
  canSaveStageView,
  defaultSavedViewTitle,
  isSavedViewId,
  persistableSyncMode,
  presentationToStageView,
  savedViewHasUnsavedChanges,
  stageViewToPresentation,
  type SavedPresentationView,
} from "./stage-views-adapter";
import type { StagePane, StageView } from "./stage-types";

const MATCH = { kind: "output", nodeId: "match", port: "places" } as const;
const MAP = { kind: "card", cardId: "card-map" } as const;

function paneOf(view: StageView, paneId: string): StagePane {
  const pane = view.panes[paneId];
  if (!pane) throw new Error(`expected pane ${paneId}`);
  return pane;
}

function pairView(overrides: Partial<StageView> = {}): StageView {
  return {
    id: "adhoc-1",
    root: {
      kind: "split",
      id: "s-root",
      axis: "row",
      ratio: 0.37,
      first: { kind: "leaf", paneId: "pa" },
      second: { kind: "leaf", paneId: "pb" },
    },
    panes: {
      pa: {
        id: "pa",
        source: { ...MATCH, historyId: "run-7" },
        mode: " table ",
      },
      pb: { id: "pb", source: MAP },
    },
    activePaneId: "pb",
    maximizedPaneId: "pb",
    coordinator: null,
    ...overrides,
  };
}

const OPTIONS: PaneSourceOption[] = [
  {
    id: "o1",
    group: "outputs",
    mark: { kind: "artifact", artifactTypeId: null },
    label: "Match places",
    source: MATCH,
  },
  {
    id: "o2",
    group: "cards",
    mark: { kind: "artifact", artifactTypeId: null },
    label: "Compose map",
    source: MAP,
  },
];

describe("saved view ids and sync modes", () => {
  it("knows a saved view id by its prefix", () => {
    expect(isSavedViewId("view-1")).toBe(true);
    expect(isSavedViewId("stage")).toBe(false);
    expect(isSavedViewId(null)).toBe(false);
    expect(isSavedViewId(undefined)).toBe(false);
  });

  it("saves a pin as follow and an unknown pane as nothing", () => {
    expect(persistableSyncMode("filter")).toBe("filter");
    expect(persistableSyncMode("off")).toBe("off");
    expect(persistableSyncMode("follow")).toBe("follow");
    expect(persistableSyncMode("pinned")).toBe("follow");
    expect(persistableSyncMode(undefined)).toBeNull();
  });
});

describe("stageViewToPresentation", () => {
  it("saves candidates as a separate view of the same queue with their own columns", () => {
    const queue = { kind: "decision-queue", nodeId: "review" } as const;
    const view = pairView({
      coordinator: queue,
      panes: {
        pa: {
          id: "pa",
          source: { ...queue, role: "candidates" },
          visibleColumns: ["label", "id"],
        },
        pb: { id: "pb", source: queue, visibleColumns: ["name"] },
      },
    });

    const saved = stageViewToPresentation(view, "Places")!;

    expect(saved.panes[0]).toMatchObject({
      source: { kind: "decision-queue", node_id: "review" },
      mode: "candidates",
    });
    expect(saved.panes[1]?.mode).toBeNull();

    const opened = presentationToStageView(saved).view;

    expect(opened.panes).toEqual(view.panes);
    expect(opened.root).toEqual(view.root);
    expect(opened.coordinator).toEqual(queue);
  });

  it("writes the wire shape: snake_case sources, modes, sync modes, no history", () => {
    const saved = stageViewToPresentation(pairView(), "  Places  ", {
      syncModes: { pa: "filter", pb: "pinned" },
      createId: () => "abc",
    });
    expect(saved).toEqual({
      id: "view-abc",
      title: "Places",
      root: {
        kind: "split",
        id: "s-root",
        axis: "row",
        ratio: 0.37,
        first: { kind: "leaf", pane_id: "pa" },
        second: { kind: "leaf", pane_id: "pb" },
      },
      panes: [
        {
          id: "pa",
          source: { kind: "output", node_id: "match", port: "places" },
          mode: "table",
          sync_mode: "filter",
          visible_columns: null,
        },
        {
          id: "pb",
          source: { kind: "card", card_id: "card-map" },
          mode: null,
          sync_mode: "follow",
          visible_columns: null,
        },
      ],
      coordinator_kind: "none",
      coordinator_node_id: null,
      coordinator_port: null,
    });
  });

  it("refuses a blank title and clamps a long one", () => {
    expect(stageViewToPresentation(pairView(), "   ")).toBeNull();
    const saved = stageViewToPresentation(pairView(), "x".repeat(200));
    expect(saved?.title).toHaveLength(120);
  });

  it("keeps a saved id, takes the view's own saved id, or mints one", () => {
    expect(
      stageViewToPresentation(pairView(), "A", { id: "view-keep" })?.id,
    ).toBe("view-keep");
    expect(stageViewToPresentation(pairView({ id: "view-own" }), "A")?.id).toBe(
      "view-own",
    );
    expect(
      stageViewToPresentation(pairView(), "A", { createId: () => "new" })?.id,
    ).toBe("view-new");
  });

  it("drops chooser and artifact panes and collapses their splits", () => {
    const view: StageView = {
      id: "v",
      root: {
        kind: "split",
        id: "s0",
        axis: "row",
        ratio: 0.95,
        first: { kind: "leaf", paneId: "pa" },
        second: {
          kind: "split",
          id: "s1",
          axis: "col",
          ratio: 0.1,
          first: { kind: "leaf", paneId: "pc" },
          second: {
            kind: "split",
            id: "s2",
            axis: "row",
            ratio: 0.5,
            first: { kind: "leaf", paneId: "pb" },
            second: { kind: "leaf", paneId: "pd" },
          },
        },
      },
      panes: {
        pa: { id: "pa", source: MATCH },
        pb: { id: "pb", source: MAP },
        pc: { id: "pc", source: { kind: "chooser" } },
        pd: {
          id: "pd",
          source: {
            kind: "artifact",
            ref: { artifact_id: "a", artifact_type: "t", schema_version: 1 },
          },
        },
      },
      activePaneId: "pa",
      maximizedPaneId: null,
      coordinator: null,
    };
    const saved = stageViewToPresentation(view, "Two");
    expect(saved?.root).toEqual({
      kind: "split",
      id: "s0",
      axis: "row",
      ratio: 0.8,
      first: { kind: "leaf", pane_id: "pa" },
      second: { kind: "leaf", pane_id: "pb" },
    });
    expect(saved?.panes.map((pane) => pane.id)).toEqual(["pa", "pb"]);
  });

  it("is null when no pane can be saved", () => {
    const chooserOnly: StageView = {
      id: "v",
      root: { kind: "leaf", paneId: "c" },
      panes: { c: { id: "c", source: { kind: "chooser" } } },
      activePaneId: "c",
      maximizedPaneId: null,
      coordinator: null,
    };
    expect(stageViewToPresentation(chooserOnly, "Nothing")).toBeNull();
    expect(canSaveStageView(chooserOnly)).toBe(false);
    expect(canSaveStageView(null)).toBe(false);
    expect(canSaveStageView(pairView())).toBe(true);
  });

  it("stores a coordinator's node and, for review, its port", () => {
    const queue = stageViewToPresentation(
      pairView({ coordinator: { kind: "decision-queue", nodeId: "apply" } }),
      "Q",
    );
    expect(queue).toMatchObject({
      coordinator_kind: "decision-queue",
      coordinator_node_id: "apply",
      coordinator_port: null,
    });
    const review = stageViewToPresentation(
      pairView({
        coordinator: {
          kind: "sequence-review",
          nodeId: "ocr",
          port: "pages",
          itemIndex: 4,
          compare: "run-1",
          history: null,
        },
      }),
      "R",
    );
    expect(review).toMatchObject({
      coordinator_kind: "sequence-review",
      coordinator_node_id: "ocr",
      coordinator_port: "pages",
    });
  });
});

describe("presentationToStageView", () => {
  it("round-trips layout, sources, modes and sync modes", () => {
    const saved = stageViewToPresentation(pairView(), "Places", {
      id: "view-1",
      syncModes: { pa: "off" },
    });
    if (!saved) throw new Error("expected a saved view");
    const { view, syncModes } = presentationToStageView(saved);
    expect(view).toEqual({
      id: "view-1",
      title: "Places",
      root: pairView().root,
      panes: {
        pa: { id: "pa", source: MATCH, mode: "table" },
        pb: { id: "pb", source: MAP },
      },
      activePaneId: "pa",
      maximizedPaneId: null,
      coordinator: null,
    });
    expect(syncModes).toEqual({ pa: "off" });
  });

  it("reopens sequence review on its first page", () => {
    const saved: SavedPresentationView = {
      id: "view-r",
      title: "Review",
      root: { kind: "leaf", pane_id: "p" },
      panes: [{ id: "p", source: { kind: "review-slot", role: "source" } }],
      coordinator_kind: "sequence-review",
      coordinator_node_id: "ocr",
      coordinator_port: "pages",
    };
    expect(presentationToStageView(saved).view.coordinator).toEqual({
      kind: "sequence-review",
      nodeId: "ocr",
      port: "pages",
      itemIndex: 0,
      compare: null,
      history: null,
    });
  });
});

describe("savedViewHasUnsavedChanges", () => {
  const saved = stageViewToPresentation(pairView(), "Places", {
    id: "view-1",
    syncModes: { pa: "filter" },
  });
  if (!saved) throw new Error("expected a saved view");
  const reopened = presentationToStageView(saved);

  it("is clean right after opening, whatever is active or maximized", () => {
    expect(
      savedViewHasUnsavedChanges(saved, reopened.view, reopened.syncModes),
    ).toBe(false);
    expect(
      savedViewHasUnsavedChanges(
        saved,
        { ...reopened.view, activePaneId: "pb", maximizedPaneId: "pb" },
        reopened.syncModes,
      ),
    ).toBe(false);
  });

  it("ignores absent versus null fields and sub-millimetre ratio drift", () => {
    const sparse: SavedPresentationView = {
      ...saved,
      panes: saved.panes.map((pane) =>
        pane.id === "pb" ? { id: pane.id, source: pane.source } : pane,
      ),
    };
    const drifted = {
      ...reopened.view,
      root: { ...reopened.view.root, ratio: 0.37004 } as StageView["root"],
    };
    expect(
      savedViewHasUnsavedChanges(sparse, drifted, reopened.syncModes),
    ).toBe(false);
  });

  it("notices a ratio, a mode, a sync mode or a source change", () => {
    const resized = {
      ...reopened.view,
      root: { ...reopened.view.root, ratio: 0.6 } as StageView["root"],
    };
    expect(savedViewHasUnsavedChanges(saved, resized, reopened.syncModes)).toBe(
      true,
    );
    expect(
      savedViewHasUnsavedChanges(saved, reopened.view, { pa: "off" }),
    ).toBe(true);
    const remoded = {
      ...reopened.view,
      panes: {
        ...reopened.view.panes,
        pb: { id: "pb", source: MAP, mode: "map" },
      },
    };
    expect(savedViewHasUnsavedChanges(saved, remoded, reopened.syncModes)).toBe(
      true,
    );
    const resourced = {
      ...reopened.view,
      panes: {
        ...reopened.view.panes,
        pb: { id: "pb", source: { kind: "card", cardId: "other" } as const },
      },
    };
    expect(
      savedViewHasUnsavedChanges(saved, resourced, reopened.syncModes),
    ).toBe(true);
  });
});

describe("defaultSavedViewTitle", () => {
  it("names the view after its panes and numbers past taken titles", () => {
    expect(defaultSavedViewTitle(pairView(), OPTIONS, [])).toBe(
      "Match places + Compose map",
    );
    expect(
      defaultSavedViewTitle(pairView(), OPTIONS, [
        "match places + compose map",
        "Match places + Compose map 2",
      ]),
    ).toBe("Match places + Compose map 3");
  });

  it("calls a decision queue a review and falls back to View", () => {
    expect(
      defaultSavedViewTitle(
        pairView({ coordinator: { kind: "decision-queue", nodeId: "q" } }),
        OPTIONS,
        [],
      ),
    ).toBe("Review decisions");
    expect(defaultSavedViewTitle(pairView(), [], ["View"])).toBe("View 2");
  });

  it("prefers a title the view was opened with", () => {
    expect(
      defaultSavedViewTitle(pairView({ title: "Scan 12" }), OPTIONS, []),
    ).toBe("Scan 12");
  });
});

describe("pane visible columns", () => {
  function columnsView(visibleColumns: readonly string[] | null): StageView {
    return pairView({
      panes: {
        pa: {
          id: "pa",
          source: { ...MATCH, historyId: "run-7" },
          visibleColumns,
        },
        pb: { id: "pb", source: MAP },
      },
    });
  }

  it("serializes columns trimmed, deduplicated in order, and null when empty", () => {
    const saved = stageViewToPresentation(
      columnsView([" score ", "ocr_text", "", "score", "match_id"]),
      "Cols",
    );
    expect(saved?.panes[0]?.visible_columns).toEqual([
      "score",
      "ocr_text",
      "match_id",
    ]);
    expect(saved?.panes[1]?.visible_columns).toBeNull();
    expect(
      stageViewToPresentation(columnsView([]), "Cols")?.panes[0]
        ?.visible_columns,
    ).toBeNull();
    expect(
      stageViewToPresentation(columnsView(null), "Cols")?.panes[0]
        ?.visible_columns,
    ).toBeNull();
  });

  it("caps the stored columns at MAX_VISIBLE_COLUMN_COUNT", () => {
    const columns = Array.from({ length: 150 }, (_, i) => `col-${i}`);
    const saved = stageViewToPresentation(columnsView(columns), "Cap");
    expect(saved?.panes[0]?.visible_columns).toHaveLength(100);
    expect(saved?.panes[0]?.visible_columns?.[99]).toBe("col-99");
  });

  it("reopens stored columns onto the pane and skips an empty list", () => {
    const saved: SavedPresentationView = {
      id: "view-c",
      title: "Cols",
      root: { kind: "leaf", pane_id: "p" },
      panes: [
        {
          id: "p",
          source: { kind: "review-slot", role: "output" },
          visible_columns: ["ocr_text", "score"],
        },
      ],
      coordinator_kind: "none",
      coordinator_node_id: null,
      coordinator_port: null,
    };
    const { view } = presentationToStageView(saved);
    expect(view.panes.p?.visibleColumns).toEqual(["ocr_text", "score"]);

    const empty: SavedPresentationView = {
      ...saved,
      panes: [
        {
          id: "p",
          source: { kind: "review-slot", role: "output" },
          visible_columns: [],
        },
      ],
    };
    expect(
      presentationToStageView(empty).view.panes.p?.visibleColumns,
    ).toBeUndefined();
    const unset: SavedPresentationView = {
      ...saved,
      panes: [{ id: "p", source: { kind: "review-slot", role: "output" } }],
    };
    expect(
      presentationToStageView(unset).view.panes.p?.visibleColumns,
    ).toBeUndefined();
  });

  it("round-trips through a saved view without a peep", () => {
    const saved = stageViewToPresentation(columnsView(["b", "a"]), "Cols", {
      id: "view-c",
    });
    if (!saved) throw new Error("expected a saved view");
    const reopened = presentationToStageView(saved);
    expect(reopened.view.panes.pa?.visibleColumns).toEqual(["b", "a"]);
    expect(
      savedViewHasUnsavedChanges(saved, reopened.view, reopened.syncModes),
    ).toBe(false);
  });

  it("marks the view dirty when columns reorder or hide, clean again when restored", () => {
    const saved = stageViewToPresentation(
      columnsView(["a", "b", "c"]),
      "Cols",
      { id: "view-c" },
    );
    if (!saved) throw new Error("expected a saved view");
    const reopened = presentationToStageView(saved);

    const reordered: StageView = {
      ...reopened.view,
      panes: {
        ...reopened.view.panes,
        pa: { ...paneOf(reopened.view, "pa"), visibleColumns: ["b", "a", "c"] },
      },
    };
    expect(
      savedViewHasUnsavedChanges(saved, reordered, reopened.syncModes),
    ).toBe(true);

    const hidden: StageView = {
      ...reopened.view,
      panes: {
        ...reopened.view.panes,
        pa: { ...paneOf(reopened.view, "pa"), visibleColumns: ["a", "b"] },
      },
    };
    expect(savedViewHasUnsavedChanges(saved, hidden, reopened.syncModes)).toBe(
      true,
    );

    // Restoring the saved order clears the dirtiness again.
    expect(
      savedViewHasUnsavedChanges(saved, reopened.view, reopened.syncModes),
    ).toBe(false);

    // A view saved without columns stays clean while they stay unset.
    const plain = stageViewToPresentation(pairView(), "Plain", {
      id: "view-p",
    });
    if (!plain) throw new Error("expected a saved view");
    const plainReopened = presentationToStageView(plain);
    expect(
      savedViewHasUnsavedChanges(
        plain,
        plainReopened.view,
        plainReopened.syncModes,
      ),
    ).toBe(false);
    const withColumns: StageView = {
      ...plainReopened.view,
      panes: {
        ...plainReopened.view.panes,
        pa: { ...paneOf(plainReopened.view, "pa"), visibleColumns: ["a"] },
      },
    };
    expect(
      savedViewHasUnsavedChanges(plain, withColumns, plainReopened.syncModes),
    ).toBe(true);
  });
});

describe("live-tool pane source", () => {
  const LIVE = { kind: "live-tool", nodeId: "geonames" } as const;

  function liveView(): StageView {
    return pairView({
      panes: {
        pa: { id: "pa", source: LIVE },
        pb: { id: "pb", source: MAP },
      },
    });
  }

  it.each([{ targets: null }, { targets: [] }, { targets: ["pb"] }])(
    "round-trips explicit and automatic map targets $targets",
    ({ targets }) => {
      for (const nodeId of [null, "lookup"]) {
        const source = {
          kind: "live-tool",
          graphId: "atlas",
          nodeId,
          targetMapPaneIds: targets,
          paused: true,
          queryNameColumn: "historic",
          queryLatColumn: "y",
          queryLonColumn: "x",
          outputPort: "places",
          outputIdColumn: "sgkp_id",
          outputLabelColumn: "haslo",
          outputLonColumn: "dlugosc",
          outputLatColumn: "szerokosc",
        } as const;
        const view = pairView({
          panes: { pa: { id: "pa", source }, pb: { id: "pb", source: MAP } },
        });
        const saved = stageViewToPresentation(view, "Atlas")!;
        expect(saved.panes[0]?.source).toEqual({
          kind: "live-tool",
          graph_id: "atlas",
          node_id: nodeId,
          target_map_pane_ids: targets,
          paused: true,
          query_name_column: "historic",
          query_lat_column: "y",
          query_lon_column: "x",
          output_port: "places",
          output_id_column: "sgkp_id",
          output_label_column: "haslo",
          output_lon_column: "dlugosc",
          output_lat_column: "szerokosc",
        });
        const reopened = presentationToStageView(saved).view;
        expect(reopened.panes.pa?.source).toEqual(source);
        expect(savedViewHasUnsavedChanges(saved, reopened)).toBe(false);
        expect(
          savedViewHasUnsavedChanges(saved, {
            ...reopened,
            panes: {
              ...reopened.panes,
              pa: { id: "pa", source: { ...source, paused: false } },
            },
          }),
        ).toBe(true);
        for (const column of [
          "outputIdColumn",
          "outputLabelColumn",
          "outputLonColumn",
          "outputLatColumn",
        ]) {
          expect(
            savedViewHasUnsavedChanges(saved, {
              ...reopened,
              panes: {
                ...reopened.panes,
                pa: { id: "pa", source: { ...source, [column]: "other" } },
              },
            }),
          ).toBe(true);
        }
      }
    },
  );

  it("keeps a name-only lookup through a saved view", () => {
    const source = { ...LIVE, queryIgnoreCoordinates: true };
    const view = pairView({
      panes: { pa: { id: "pa", source }, pb: { id: "pb", source: MAP } },
    });

    const saved = stageViewToPresentation(view, "Atlas")!;
    const reopened = presentationToStageView(saved).view;

    expect(saved.panes[0]?.source).toMatchObject({
      query_ignore_coordinates: true,
    });
    expect(reopened.panes.pa?.source).toMatchObject(source);
    expect(savedViewHasUnsavedChanges(saved, reopened)).toBe(false);
    expect(
      savedViewHasUnsavedChanges(saved, {
        ...reopened,
        panes: { ...reopened.panes, pa: { id: "pa", source: LIVE } },
      }),
    ).toBe(true);
  });

  it("reads the server's false default as no change", () => {
    const saved = stageViewToPresentation(liveView(), "Live")!;
    const stored = {
      ...saved,
      panes: saved.panes.map((pane) =>
        pane.source.kind === "live-tool"
          ? {
              ...pane,
              source: { ...pane.source, query_ignore_coordinates: false },
            }
          : pane,
      ),
    };

    const reopened = presentationToStageView(stored).view;

    expect(savedViewHasUnsavedChanges(saved, reopened)).toBe(false);
  });

  it("saves results only when the explicit map cannot persist", () => {
    const saved = stageViewToPresentation(
      pairView({
        panes: {
          pa: { id: "pa", source: { ...LIVE, targetMapPaneIds: ["pb"] } },
          pb: { id: "pb", source: { kind: "chooser" } },
        },
      }),
      "Live",
    );
    expect(saved?.panes[0]?.source).toMatchObject({ target_map_pane_ids: [] });
  });

  it("saves as a live-tool wire source and reopens as a live-tool pane", () => {
    const saved = stageViewToPresentation(liveView(), "Live", {
      id: "view-live",
    });
    if (!saved) throw new Error("expected a saved view");
    expect(saved.panes[0]?.source).toEqual({
      kind: "live-tool",
      node_id: "geonames",
    });
    const { view, syncModes } = presentationToStageView(saved);
    expect(view.panes.pa?.source).toEqual(LIVE);
    expect(syncModes).toEqual({});
    expect(canSaveStageView(liveView())).toBe(true);
  });

  it("is clean after a round trip and dirty when the pinned step changes", () => {
    const saved = stageViewToPresentation(liveView(), "Live", {
      id: "view-live",
    });
    if (!saved) throw new Error("expected a saved view");
    const reopened = presentationToStageView(saved);
    expect(
      savedViewHasUnsavedChanges(saved, reopened.view, reopened.syncModes),
    ).toBe(false);
    const repinned: StageView = {
      ...reopened.view,
      panes: {
        ...reopened.view.panes,
        pa: { id: "pa", source: { kind: "live-tool", nodeId: "other" } },
      },
    };
    expect(
      savedViewHasUnsavedChanges(saved, repinned, reopened.syncModes),
    ).toBe(true);
    // A live-tool pane is not a node pane on the same step.
    const asNode: StageView = {
      ...reopened.view,
      panes: {
        ...reopened.view.panes,
        pa: { id: "pa", source: { kind: "node", nodeId: "geonames" } },
      },
    };
    expect(savedViewHasUnsavedChanges(saved, asNode, reopened.syncModes)).toBe(
      true,
    );
  });

  it("names the view after the live-tool option's label", () => {
    const options: PaneSourceOption[] = [
      ...OPTIONS,
      {
        id: "live-tool:geonames",
        group: "steps",
        mark: { kind: "decisions" },
        label: "Search GeoNames",
        source: LIVE,
      },
    ];
    expect(defaultSavedViewTitle(liveView(), options, [])).toBe(
      "Search GeoNames + Compose map",
    );
  });
});

it("round-trips separate queue and result conditions and detects clearing", () => {
  const queue = { kind: "decision-queue", nodeId: "review" } as const;
  const view = pairView({
    coordinator: queue,
    panes: {
      pa: {
        id: "pa",
        source: MATCH,
        filters: [{ column: "longitude", op: "is_empty" }],
      },
      pb: {
        id: "pb",
        source: queue,
        filters: [
          { column: "status", op: "in", value: ["picked", "approved"] },
        ],
      },
    },
  });

  const saved = stageViewToPresentation(view, "Filtered", {
    id: "view-filtered",
  })!;
  const opened = presentationToStageView(saved).view;

  expect(opened.panes).toEqual(view.panes);
  expect(savedViewHasUnsavedChanges(saved, opened)).toBe(false);
  const cleared = {
    ...opened,
    panes: { ...opened.panes, pb: { id: "pb", source: queue } },
  };
  expect(savedViewHasUnsavedChanges(saved, cleared)).toBe(true);
});
