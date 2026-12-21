import { describe, expect, it } from "vitest";

import type { ResolvedLineageTarget } from "@/lib/api";

import type {
  ArtifactLineageIncoming,
  ArtifactLineageSelection,
} from "../artifact-interactions";
import {
  convertResolvedTarget,
  incomingLineageForPane,
  INITIAL_STAGE_LINEAGE_STATE,
  lineageTargetArtifactIds,
  reduceStageLineage,
  type StageLineageState,
} from "./stage-lineage-reducer";

const ROW_3: ArtifactLineageSelection = {
  artifactId: "table-a",
  items: [{ kind: "row", index: 3 }],
};

function resolved(
  overrides: Partial<ArtifactLineageIncoming> = {},
): ArtifactLineageIncoming {
  return {
    syncMode: "follow",
    sourcePaneId: "pane-a",
    status: "resolved",
    relationship: "downstream",
    rowIndices: [7],
    featureMatches: [],
    regionIndices: [],
    ...overrides,
  };
}

function published(): StageLineageState {
  return reduceStageLineage(INITIAL_STAGE_LINEAGE_STATE, {
    type: "publish_selection",
    paneId: "pane-a",
    selection: ROW_3,
  });
}

function withAnswer(
  state: StageLineageState,
  answer: Record<string, ArtifactLineageIncoming>,
): StageLineageState {
  return reduceStageLineage(state, {
    type: "resolution_received",
    requestSeq: state.requestSeq,
    resolvedByArtifactId: answer,
  });
}

describe("reduceStageLineage", () => {
  it("publishes a selection and starts a resolve", () => {
    const state = published();
    expect(state.activeSourcePaneId).toBe("pane-a");
    expect(state.activeSelection).toEqual(ROW_3);
    expect(state.requestSeq).toBe(1);
  });

  it("keeps the same state for an unchanged selection, so React cannot loop", () => {
    const state = published();
    const again = reduceStageLineage(state, {
      type: "publish_selection",
      paneId: "pane-a",
      selection: { artifactId: "table-a", items: [{ kind: "row", index: 3 }] },
    });
    expect(again).toBe(state);
  });

  it("clears the selection and its answer, keeping modes and pins", () => {
    let state = published();
    state = reduceStageLineage(state, {
      type: "set_sync_mode",
      paneId: "pane-b",
      mode: "pinned",
      snapshotIncoming: resolved(),
    });
    state = withAnswer(state, { "map-b": resolved() });
    const cleared = reduceStageLineage(state, {
      type: "publish_selection",
      paneId: "pane-a",
      selection: null,
    });
    expect(cleared.activeSourcePaneId).toBeNull();
    expect(cleared.activeSelection).toBeNull();
    expect(cleared.resolvedByArtifactId).toEqual({});
    expect(cleared.syncModes).toEqual({ "pane-b": "pinned" });
    expect(cleared.pinnedIncoming["pane-b"]?.syncMode).toBe("pinned");
    expect(cleared.requestSeq).toBe(state.requestSeq + 1);
  });

  it("treats an empty item list as a clear", () => {
    const cleared = reduceStageLineage(published(), {
      type: "publish_selection",
      paneId: "pane-a",
      selection: { artifactId: "table-a", items: [] },
    });
    expect(cleared.activeSelection).toBeNull();
  });

  it("ignores a clear from a pane that did not publish", () => {
    const state = published();
    const next = reduceStageLineage(state, {
      type: "publish_selection",
      paneId: "pane-b",
      selection: null,
    });
    expect(next).toBe(state);
  });

  it("drops a stale resolution", () => {
    const first = published();
    const second = reduceStageLineage(first, {
      type: "publish_selection",
      paneId: "pane-a",
      selection: { artifactId: "table-a", items: [{ kind: "row", index: 4 }] },
    });
    const stale = reduceStageLineage(second, {
      type: "resolution_received",
      requestSeq: first.requestSeq,
      resolvedByArtifactId: { "map-b": resolved() },
    });
    expect(stale).toBe(second);
    const fresh = withAnswer(second, { "map-b": resolved() });
    expect(fresh.resolvedByArtifactId["map-b"]).toEqual(resolved());
  });

  it("stores a pinned snapshot and drops it when the pane follows again", () => {
    const pinned = reduceStageLineage(INITIAL_STAGE_LINEAGE_STATE, {
      type: "set_sync_mode",
      paneId: "pane-b",
      mode: "pinned",
      snapshotIncoming: resolved(),
    });
    expect(pinned.pinnedIncoming["pane-b"]).toEqual(
      resolved({ syncMode: "pinned" }),
    );
    const following = reduceStageLineage(pinned, {
      type: "set_sync_mode",
      paneId: "pane-b",
      mode: "filter",
      snapshotIncoming: null,
    });
    expect(following.syncModes["pane-b"]).toBe("filter");
    expect("pane-b" in following.pinnedIncoming).toBe(false);
  });

  it("prunes closed panes and forgets a selection whose publisher closed", () => {
    let state = published();
    state = reduceStageLineage(state, {
      type: "set_sync_mode",
      paneId: "pane-c",
      mode: "off",
      snapshotIncoming: null,
    });
    state = withAnswer(state, { "map-b": resolved() });
    const unchanged = reduceStageLineage(state, {
      type: "prune_panes",
      openPaneIds: ["pane-a", "pane-b", "pane-c"],
    });
    expect(unchanged).toBe(state);

    const pruned = reduceStageLineage(state, {
      type: "prune_panes",
      openPaneIds: ["pane-b"],
    });
    expect(pruned.syncModes).toEqual({});
    expect(pruned.activeSourcePaneId).toBeNull();
    expect(pruned.activeSelection).toBeNull();
    expect(pruned.resolvedByArtifactId).toEqual({});
  });

  it("applies a saved view's modes whole and lets go of earlier pins", () => {
    let state = withAnswer(published(), { "map-b": resolved() });
    state = reduceStageLineage(state, {
      type: "set_sync_mode",
      paneId: "pane-b",
      mode: "pinned",
      snapshotIncoming: resolved(),
    });
    const modes = { "pane-x": "filter", "pane-y": "off" } as const;
    const applied = reduceStageLineage(state, {
      type: "apply_sync_modes",
      modes,
    });
    expect(applied.syncModes).toEqual(modes);
    expect(applied.syncModes).not.toBe(modes);
    expect(applied.pinnedIncoming).toEqual({});
    // The live selection is the publisher's business, not the view's.
    expect(applied.activeSelection).toEqual(ROW_3);
  });

  it("unpins a pane that moves to another artifact, so the old pin never leaks", () => {
    let state = withAnswer(published(), { "map-b": resolved() });
    state = reduceStageLineage(state, {
      type: "set_sync_mode",
      paneId: "pane-b",
      mode: "pinned",
      snapshotIncoming: resolved(),
    });
    state = reduceStageLineage(state, {
      type: "set_sync_mode",
      paneId: "pane-c",
      mode: "off",
      snapshotIncoming: null,
    });
    const changed = reduceStageLineage(state, {
      type: "pane_artifact_changed",
      paneId: "pane-b",
    });
    expect(changed.syncModes).toEqual({ "pane-c": "off" });
    expect(changed.pinnedIncoming).toEqual({});
    // Another pane's selection is still the one being linked.
    expect(changed.activeSourcePaneId).toBe("pane-a");
    expect(changed.activeSelection).toEqual(ROW_3);
    expect(changed.requestSeq).toBe(state.requestSeq);
    expect(incomingLineageForPane(changed, "pane-b", "map-b")).toEqual(
      resolved(),
    );

    // A pane that is neither pinned nor publishing keeps its mode untouched.
    expect(
      reduceStageLineage(changed, {
        type: "pane_artifact_changed",
        paneId: "pane-c",
      }),
    ).toBe(changed);
  });

  it("drops the selection when its publisher moves to another artifact", () => {
    const state = withAnswer(published(), { "map-b": resolved() });
    const changed = reduceStageLineage(state, {
      type: "pane_artifact_changed",
      paneId: "pane-a",
    });
    expect(changed.activeSourcePaneId).toBeNull();
    expect(changed.activeSelection).toBeNull();
    expect(changed.resolvedByArtifactId).toEqual({});
    expect(changed.requestSeq).toBe(state.requestSeq + 1);
  });
});

describe("convertResolvedTarget", () => {
  it("keeps the backend's hop count when it sends one", () => {
    const target: ResolvedLineageTarget = {
      artifact_id: "table-b",
      artifact_type: "table.data",
      relationship: "downstream",
      status: "resolved",
      hops: 2,
      matches: [{ artifact_id: "table-b", kind: "row", index: 1 }],
    };
    expect(convertResolvedTarget("pane-a", target).hops).toBe(2);
    expect(
      convertResolvedTarget("pane-a", { ...target, hops: null }),
    ).not.toHaveProperty("hops");
  });

  it("splits matches into rows, features and regions", () => {
    const target: ResolvedLineageTarget = {
      artifact_id: "map-b",
      artifact_type: "geo.map_document",
      relationship: "downstream",
      status: "resolved",
      matches: [
        { artifact_id: "table-x", kind: "row", index: 9 },
        { artifact_id: "table-x", kind: "row", index: 2 },
        { artifact_id: "table-x", kind: "row", index: 9 },
        {
          artifact_id: "features-1",
          kind: "feature",
          index: 4,
          layer_id: "layer-1",
          roles: ["reference"],
        },
        { artifact_id: "features-2", kind: "feature", index: 0 },
        { artifact_id: "ocr", kind: "region", index: 5 },
        { artifact_id: "ocr", kind: "item", id: "abc" },
        { artifact_id: "table-x", kind: "row", id: "no-index" },
      ],
    };
    expect(convertResolvedTarget("pane-a", target)).toEqual({
      syncMode: "follow",
      sourcePaneId: "pane-a",
      status: "resolved",
      relationship: "downstream",
      rowIndices: [2, 9],
      featureMatches: [
        {
          artifactId: "features-1",
          layerId: "layer-1",
          featureIndex: 4,
          roles: ["reference"],
        },
        { artifactId: "features-2", layerId: null, featureIndex: 0, roles: [] },
      ],
      regionIndices: [5],
      pageMatches: [{ artifactId: "ocr", kind: "item", id: "abc" }],
    });
  });
});

describe("incomingLineageForPane", () => {
  const answered = withAnswer(published(), {
    "map-b": resolved(),
    "table-a": resolved({ relationship: "self", rowIndices: [3] }),
    "loose-c": resolved({ status: "unrelated", relationship: "unrelated" }),
  });

  it("never echoes the publisher's selection back to it", () => {
    expect(incomingLineageForPane(answered, "pane-a", "table-a")).toBeNull();
  });

  it("follows by default and carries the pane's mode", () => {
    expect(incomingLineageForPane(answered, "pane-b", "map-b")).toEqual(
      resolved(),
    );
    const filtering = reduceStageLineage(answered, {
      type: "set_sync_mode",
      paneId: "pane-b",
      mode: "filter",
      snapshotIncoming: null,
    });
    expect(incomingLineageForPane(filtering, "pane-b", "map-b")?.syncMode).toBe(
      "filter",
    );
  });

  it("answers a second pane on the publisher's own artifact", () => {
    expect(
      incomingLineageForPane(answered, "pane-d", "table-a")?.rowIndices,
    ).toEqual([3]);
  });

  it("is silent for unrelated, unknown, off and artifact-less panes", () => {
    expect(incomingLineageForPane(answered, "pane-c", "loose-c")).toBeNull();
    expect(incomingLineageForPane(answered, "pane-c", "nothing")).toBeNull();
    expect(incomingLineageForPane(answered, "pane-b", null)).toBeNull();
    const off = reduceStageLineage(answered, {
      type: "set_sync_mode",
      paneId: "pane-b",
      mode: "off",
      snapshotIncoming: null,
    });
    expect(incomingLineageForPane(off, "pane-b", "map-b")).toBeNull();
  });

  it("holds the pinned snapshot after the selection moves on", () => {
    let state = reduceStageLineage(answered, {
      type: "set_sync_mode",
      paneId: "pane-b",
      mode: "pinned",
      snapshotIncoming: resolved(),
    });
    state = reduceStageLineage(state, {
      type: "publish_selection",
      paneId: "pane-a",
      selection: { artifactId: "table-a", items: [{ kind: "row", index: 8 }] },
    });
    state = withAnswer(state, { "map-b": resolved({ rowIndices: [11] }) });
    expect(incomingLineageForPane(state, "pane-b", "map-b")).toEqual(
      resolved({ syncMode: "pinned" }),
    );
  });
});

describe("lineageTargetArtifactIds", () => {
  it("lists listening panes but not the publisher, pinned or off panes", () => {
    let state = published();
    state = reduceStageLineage(state, {
      type: "set_sync_mode",
      paneId: "pane-c",
      mode: "off",
      snapshotIncoming: null,
    });
    state = reduceStageLineage(state, {
      type: "set_sync_mode",
      paneId: "pane-d",
      mode: "pinned",
      snapshotIncoming: null,
    });
    expect(
      lineageTargetArtifactIds(state, [
        { paneId: "pane-a", artifactId: "table-a" },
        { paneId: "pane-b", artifactId: "map-b" },
        { paneId: "pane-c", artifactId: "map-c" },
        { paneId: "pane-d", artifactId: "map-d" },
        { paneId: "pane-e", artifactId: null },
        { paneId: "pane-f", artifactId: "map-b" },
      ]),
    ).toEqual(["map-b"]);
  });
});

describe("sequence lineage", () => {
  const members = ["c", "a", "b"];
  const target: ResolvedLineageTarget = {
    artifact_id: "c",
    artifact_type: "file.image",
    relationship: "upstream",
    status: "resolved",
    matches: [],
  };
  const answers = {
    c: convertResolvedTarget("pane-a", target, 1),
    a: convertResolvedTarget(
      "pane-a",
      {
        ...target,
        artifact_id: "a",
        matches: [{ artifact_id: "a", kind: "page", index: 0 }],
      },
      1,
    ),
    b: convertResolvedTarget(
      "pane-a",
      {
        ...target,
        artifact_id: "b",
        matches: [{ artifact_id: "b", kind: "item", index: 0 }],
      },
      1,
    ),
  };

  it("distinguishes an empty resolution from a linked scan", () => {
    const emptyAnswers = Object.fromEntries(
      members.map((id) => [
        id,
        convertResolvedTarget("pane-a", { ...target, artifact_id: id }, 1),
      ]),
    );
    const state = withAnswer(published(), emptyAnswers);

    const empty = incomingLineageForPane(state, "images", "c", members);

    expect(empty).toMatchObject({ status: "no_match", pageMatches: [] });
  });

  it("treats an incomplete sequence resolution as unknown instead of no match", () => {
    const state = withAnswer(published(), {
      c: answers.c,
      a: convertResolvedTarget("pane-a", { ...target, artifact_id: "a" }, 1),
    });

    const incomplete = incomingLineageForPane(state, "images", "c", members);

    expect(incomplete).toBeNull();
  });

  it.each(["follow", "filter"] as const)(
    "aggregates by artifact in %s mode",
    (mode) => {
      const state = reduceStageLineage(withAnswer(published(), answers), {
        type: "set_sync_mode",
        paneId: "images",
        mode,
        snapshotIncoming: null,
      });

      const incoming = incomingLineageForPane(state, "images", "c", members);

      expect(incoming).toMatchObject({
        syncMode: mode,
        status: "resolved",
        selectionRevision: 1,
        pageMatches: [
          { artifactId: "a", kind: "page", index: 0 },
          { artifactId: "b", kind: "item", index: 0 },
        ],
      });
    },
  );

  it("pins the whole answer and stops receiving it when switched off", () => {
    const state = withAnswer(published(), answers);
    const snapshotIncoming = incomingLineageForPane(
      state,
      "images",
      "c",
      members,
    );

    const pinned = reduceStageLineage(state, {
      type: "set_sync_mode",
      paneId: "images",
      mode: "pinned",
      snapshotIncoming,
    });
    const cleared = reduceStageLineage(pinned, {
      type: "publish_selection",
      paneId: "pane-a",
      selection: null,
    });

    expect(incomingLineageForPane(cleared, "images", "c", members)).toEqual({
      ...snapshotIncoming,
      syncMode: "pinned",
    });

    const off = reduceStageLineage(cleared, {
      type: "set_sync_mode",
      paneId: "images",
      mode: "off",
      snapshotIncoming: null,
    });

    expect(incomingLineageForPane(off, "images", "c", members)).toBeNull();
  });
});
