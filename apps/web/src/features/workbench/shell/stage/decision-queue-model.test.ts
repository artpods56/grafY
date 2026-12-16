import { describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import { haversineKm } from "../../artifacts/geo-map/edit-overlay";
import {
  computeRowSnapshotHash,
  INITIAL_SHARED_EDIT_STATE,
  reduceSharedEdit,
  type InspectionContext,
  type ProposalEvidence,
  type RecordDecision,
  type RecordDraft,
  type SharedEditState,
} from "../../artifacts/presentation/shared-record-edit-reducer";
import { runEffectReducer } from "@/lib/state/effect-reducer";
import {
  buildDecidedPinsForOverlay,
  buildDecisionOriginCommands,
  buildDecisionQueueRows,
  buildInlineDecisionInsertCommands,
  buildMapEditOverlayForItem,
  cheapDownstreamTargets,
  decisionBucket,
  filterItems,
  findSafeKeyColumn,
  lookupCell,
  parseDecisionQueueConfig,
  resolveColumnId,
  suggestDecisionColumns,
  type DecisionQueueConfig,
  type TablePayload,
  type TablePayloadColumn,
} from "./decision-queue-model";

const COLUMNS: TablePayloadColumn[] = [
  { id: "seat_id", title: "Seat", value_type: "text" },
  { id: "name", title: "Name", value_type: "text" },
  { id: "longitude", title: "Longitude", value_type: "number" },
  { id: "latitude", title: "Latitude", value_type: "number" },
  { id: "source", title: "Source", value_type: "text" },
  { id: "match_status", title: "Match status", value_type: "text" },
];

function config(
  overrides: Partial<DecisionQueueConfig> = {},
): DecisionQueueConfig {
  return {
    keyColumn: "seat_id",
    mode: "single_row",
    labelColumn: "name",
    lonColumn: "longitude",
    latColumn: "latitude",
    candidateSourceColumn: null,
    autoStatusColumn: null,
    autoResolvedValue: "auto_agreed",
    ...overrides,
  };
}

function table(
  rows: Record<string, unknown>[],
  columns: readonly TablePayloadColumn[] = COLUMNS,
): TablePayload {
  return { columns, rows };
}

function decision(
  key: string,
  overrides: Partial<RecordDecision> = {},
): RecordDecision {
  return {
    key,
    status: "approved",
    pickedCandidate: null,
    lon: null,
    lat: null,
    note: null,
    fieldOverrides: {},
    basedOnHash: "hash",
    decidedBy: "Ada",
    decidedAt: "2026-12-01T00:00:00.000Z",
    ...overrides,
  };
}

function state(overrides: Partial<SharedEditState> = {}): SharedEditState {
  return { ...INITIAL_SHARED_EDIT_STATE, ...overrides };
}

function artifact(id: string): ArtifactRef {
  return {
    artifact_id: id,
    artifact_type: "table.data",
    schema_version: 1,
    content_hash: null,
  };
}

describe("parseDecisionQueueConfig", () => {
  it("reads the node's snake_case fields and defaults the rest", () => {
    expect(
      parseDecisionQueueConfig({
        key_column: " seat_id ",
        mode: "candidate_groups",
        label_column: "name",
        lon_column: "",
        lat_column: "latitude",
        candidate_source_column: "source",
        auto_status_column: "match_status",
      }),
    ).toEqual({
      keyColumn: "seat_id",
      mode: "candidate_groups",
      labelColumn: "name",
      lonColumn: null,
      latColumn: "latitude",
      candidateSourceColumn: "source",
      autoStatusColumn: "match_status",
      autoResolvedValue: "auto_agreed",
    });
  });

  it("returns null when the key column is missing or blank", () => {
    expect(parseDecisionQueueConfig(null)).toBeNull();
    expect(parseDecisionQueueConfig({})).toBeNull();
    expect(parseDecisionQueueConfig({ key_column: "  " })).toBeNull();
  });

  it("keeps an explicit auto-resolved value and falls back to one row", () => {
    expect(
      parseDecisionQueueConfig({
        key_column: "seat_id",
        mode: "nope",
        auto_resolved_value: "settled",
      }),
    ).toMatchObject({ mode: "single_row", autoResolvedValue: "settled" });
  });
});

describe("resolveColumnId", () => {
  it("matches an id before a title, and rejects an ambiguous title", () => {
    expect(resolveColumnId(COLUMNS, "name")).toBe("name");
    expect(resolveColumnId(COLUMNS, "Seat")).toBe("seat_id");
    expect(resolveColumnId(COLUMNS, "missing")).toBeNull();
    const ambiguous: TablePayloadColumn[] = [
      { id: "a", title: "Name", value_type: "text" },
      { id: "b", title: "Name", value_type: "text" },
    ];
    expect(resolveColumnId(ambiguous, "Name")).toBeNull();
    expect(resolveColumnId(ambiguous, "a")).toBe("a");
  });
});

describe("buildDecisionQueueRows", () => {
  it("uses the reviewed name for lookup before and after save, and restores the source on reset", () => {
    const source = table([{ seat_id: "a", name: "с. Городецъ" }]);
    const edit = decision("a", {
      status: "edited",
      fieldOverrides: { name: "Adamówka" },
    });
    const read = (changes: Partial<SharedEditState>) =>
      buildDecisionQueueRows(source, config(), state(changes)).items[0]!;
    const draft = { ...edit, dirty: true };
    const pending = read({ drafts: { a: draft } });
    expect(pending.queryLabel).toBe("Adamówka");
    expect(pending.baseRow.name).toBe("с. Городецъ");
    expect(read({ committed: { a: edit } }).queryLabel).toBe("Adamówka");
    expect(
      read({
        committed: { a: edit },
        drafts: { a: { ...draft, fieldOverrides: { name: "" } } },
      }).queryLabel,
    ).toBeNull();
    expect(read({}).queryLabel).toBe("с. Городецъ");
  });

  it("lists one row per key in first-seen order and reads the decision pin", () => {
    const firstAlpha = {
      seat_id: "a",
      name: "Alpha",
      longitude: 1,
      latitude: 2,
    };
    const secondAlpha = {
      seat_id: "a",
      name: "Alpha again",
      longitude: 9,
      latitude: 9,
    };
    const rows = [
      { seat_id: "b", name: "Beta", longitude: 3, latitude: 4 },
      firstAlpha,
      { seat_id: " ", name: "Blank", longitude: 0, latitude: 0 },
      secondAlpha,
    ];
    const hashA = computeRowSnapshotHash([firstAlpha, secondAlpha]);
    const queue = buildDecisionQueueRows(
      table(rows),
      config(),
      state({
        committed: {
          a: decision("a", {
            status: "manual_pin",
            lon: 11,
            lat: 12,
            basedOnHash: hashA,
          }),
        },
      }),
    );

    expect(queue.items.map((item) => item.key)).toEqual(["b", "a"]);
    const beta = queue.items[0];
    const alpha = queue.items[1];
    expect(beta?.title).toBe("Beta");
    expect(beta?.candidates).toEqual([]);
    expect(beta?.originalPin).toEqual({ lon: 3, lat: 4 });
    expect(beta?.effectivePin).toEqual({ lon: 3, lat: 4 });
    expect(beta?.autoResolved).toBe(false);
    expect(beta?.decision).toBeNull();
    expect(alpha?.mode).toBe("single_row");
    expect(alpha?.candidates.map((candidate) => candidate.label)).toEqual([
      "Alpha",
      "Alpha again",
    ]);
    expect(alpha?.originalPin).toEqual({ lon: 1, lat: 2 });
    expect(alpha?.effectivePin).toEqual({ lon: 11, lat: 12 });
    expect(alpha?.effectiveLon).toBe(11);
    expect(alpha?.effectiveLat).toBe(12);
    expect(alpha?.hasNewData).toBe(false);
    expect(alpha?.currentHash).toBe(hashA);
    expect(alpha?.baseRow.name).toBe("Alpha");
    expect(queue.counts).toEqual({
      pending: 1,
      proposed: 0,
      handback: 0,
      verified: 1,
      rejected: 0,
      newData: 0,
      all: 2,
    });
  });

  it("groups candidates, keeps order, and measures distance from the first pin", () => {
    const first = {
      seat_id: "a",
      name: "OCR name",
      source: "ocr",
      longitude: 27.5,
      latitude: 53.9,
    };
    const second = {
      seat_id: "a",
      name: "Geo name",
      source: "geonames",
      longitude: 27.6,
      latitude: 53.9,
    };
    const alone = {
      seat_id: "b",
      name: "Beta",
      source: "ocr",
      longitude: 30,
      latitude: 54,
    };
    const queue = buildDecisionQueueRows(
      table([first, second, alone]),
      config({
        mode: "candidate_groups",
        candidateSourceColumn: "source",
      }),
      state({
        committed: {
          a: decision("a", {
            status: "picked",
            pickedCandidate: "geonames",
            lon: 9,
            lat: 8,
          }),
        },
      }),
    );

    const alpha = queue.items[0];
    expect(alpha?.key).toBe("a");
    expect(alpha?.subtitle).toBe("geonames");
    expect(alpha?.baseRow).toMatchObject({
      name: "Geo name",
      source: "geonames",
    });
    expect(alpha?.originalPin).toEqual({ lon: 27.6, lat: 53.9 });
    expect(alpha?.effectivePin).toEqual({ lon: 9, lat: 8 });
    expect(alpha?.candidates.map((candidate) => candidate.id)).toEqual([
      "ocr",
      "geonames",
    ]);
    expect(alpha?.candidates[0]?.distanceKm).toBe(0);
    expect(alpha?.candidates[1]?.distanceKm).toBeCloseTo(
      haversineKm({ lon: 27.5, lat: 53.9 }, { lon: 27.6, lat: 53.9 }),
    );
    expect(alpha?.candidates[1]?.fields).toMatchObject({ name: "Geo name" });
    expect(queue.items[1]?.candidates).toHaveLength(1);
    expect(queue.items[1]?.candidates[0]?.distanceKm).toBe(0);
  });

  it("treats an auto-resolved row as verified until a person decides", () => {
    const queue = buildDecisionQueueRows(
      table([
        {
          seat_id: "clean",
          name: "Clean",
          longitude: 1,
          latitude: 2,
          match_status: "auto_agreed",
        },
        {
          seat_id: "open",
          name: "Open",
          longitude: 3,
          latitude: 4,
          match_status: "conflict",
        },
        {
          seat_id: "human",
          name: "Human",
          longitude: 5,
          latitude: 6,
          match_status: "auto_agreed",
        },
      ]),
      config({ autoStatusColumn: "match_status" }),
      state({
        committed: { human: decision("human", { status: "approved" }) },
      }),
    );

    expect(queue.items.map((item) => [item.key, item.autoResolved])).toEqual([
      ["clean", true],
      ["open", false],
      ["human", false],
    ]);
    expect(queue.counts).toMatchObject({ pending: 1, verified: 2, all: 3 });
    expect(
      filterItems(queue.items, "pending", "").map((item) => item.key),
    ).toEqual(["open"]);
    expect(
      filterItems(queue.items, "verified", "HUM").map((item) => item.key),
    ).toEqual(["human"]);
  });

  it("keeps an unsaved adjustment in the pending queue until it is settled or saved", () => {
    const rows = [
      { seat_id: "picked", name: "Picked", longitude: 1, latitude: 2 },
      { seat_id: "edited", name: "Edited", longitude: 3, latitude: 4 },
      { seat_id: "approved", name: "Approved", longitude: 5, latitude: 6 },
      { seat_id: "refused", name: "Refused", longitude: 7, latitude: 8 },
      { seat_id: "saved", name: "Saved", longitude: 9, latitude: 10 },
      { seat_id: "untouched", name: "Untouched", longitude: 11, latitude: 12 },
    ];
    const rowByKey = (key: string) => {
      const row = rows.find((entry) => entry.seat_id === key);
      if (!row) throw new Error(`missing row ${key}`);
      return row;
    };
    const drafts: Record<string, RecordDraft> = {};
    for (const [key, status] of [
      ["picked", "picked"],
      ["edited", "edited"],
      ["approved", "approved"],
      ["refused", "rejected"],
    ] as const) {
      drafts[key] = {
        key,
        status,
        pickedCandidate: null,
        lon: null,
        lat: null,
        note: null,
        fieldOverrides: {},
        basedOnHash: computeRowSnapshotHash([rowByKey(key)]),
        dirty: true,
      };
    }
    const queue = buildDecisionQueueRows(
      table(rows),
      config(),
      state({
        committed: {
          saved: decision("saved", {
            basedOnHash: computeRowSnapshotHash([rowByKey("saved")]),
          }),
        },
        drafts,
      }),
    );

    // A candidate picked or a field edited is work in hand, so the record
    // stays where the person can keep reviewing it.
    expect(queue.counts).toEqual({
      pending: 3,
      proposed: 0,
      handback: 0,
      verified: 2,
      rejected: 1,
      newData: 0,
      all: 6,
    });
    expect(
      filterItems(queue.items, "pending", "").map((item) => item.key),
    ).toEqual(["picked", "edited", "untouched"]);
    expect(
      filterItems(queue.items, "verified", "").map((item) => item.key),
    ).toEqual(["approved", "saved"]);
    expect(
      filterItems(queue.items, "rejected", "").map((item) => item.key),
    ).toEqual(["refused"]);
  });

  it("flags a hash mismatch, a rejection, and decisions whose key left the table", () => {
    const row = { seat_id: "a", name: "Alpha", longitude: 1, latitude: 2 };
    const current = computeRowSnapshotHash([row]);
    const draft: RecordDraft = {
      key: "ghost",
      status: "edited",
      pickedCandidate: null,
      lon: null,
      lat: null,
      note: null,
      fieldOverrides: { name: "still here" },
      basedOnHash: current,
      dirty: true,
    };
    const queue = buildDecisionQueueRows(
      table([row]),
      config(),
      state({
        committed: {
          a: decision("a", { basedOnHash: "stale-hash", status: "edited" }),
          gone: decision("gone", { status: "rejected" }),
          ghost: decision("ghost", { status: "approved" }),
        },
        drafts: { ghost: draft, "draft-only": { ...draft, key: "draft-only" } },
      }),
    );

    expect(queue.items[0]?.hasNewData).toBe(true);
    expect(queue.orphanKeys).toEqual(["gone", "ghost"]);
    expect(queue.counts).toEqual({
      pending: 0,
      proposed: 0,
      handback: 0,
      verified: 1,
      rejected: 0,
      newData: 1,
      all: 1,
    });
    expect(filterItems(queue.items, "new_data", "alpha")).toHaveLength(1);
    expect(filterItems(queue.items, "rejected", "")).toEqual([]);
  });
});

describe("buildMapEditOverlayForItem", () => {
  it("drops candidates without coordinates and marks the picked one", () => {
    const queue = buildDecisionQueueRows(
      table([
        {
          seat_id: "a",
          name: "OCR",
          source: "ocr",
          longitude: 1,
          latitude: 2,
        },
        { seat_id: "a", name: "No pin", source: "note", longitude: null },
      ]),
      config({ mode: "candidate_groups", candidateSourceColumn: "source" }),
      state({
        committed: {
          a: decision("a", { status: "picked", pickedCandidate: "ocr" }),
        },
      }),
    );
    const item = queue.items[0];
    expect(item).toBeDefined();
    if (!item) return;
    const onToolModeChange = vi.fn();
    const onMoveOrDropPin = vi.fn();
    const onPickCandidate = vi.fn();
    const overlay = buildMapEditOverlayForItem(item, "move-pin", 15, {
      onToolModeChange,
      onMoveOrDropPin,
      onPickCandidate,
    });

    expect(overlay.activeKey).toBe("a");
    expect(overlay.toolMode).toBe("move-pin");
    // The radius is carried as given; the map rings only a positive one.
    expect(overlay.radiusKm).toBe(15);
    expect(overlay).not.toHaveProperty("onRadiusKmChange");
    expect(overlay.originalPin).toEqual({ lon: 1, lat: 2 });
    expect(overlay.candidates).toEqual([
      expect.objectContaining({
        id: "ocr",
        lon: 1,
        lat: 2,
        selected: true,
        distanceKm: 0,
      }),
    ]);
    overlay.onToolModeChange("select");
    overlay.onMoveOrDropPin(4, 5);
    overlay.onPickCandidate?.("ocr");
    expect(onToolModeChange).toHaveBeenCalledWith("select");
    expect(onMoveOrDropPin).toHaveBeenCalledWith(4, 5);
    expect(onPickCandidate).toHaveBeenCalledWith("ocr");
  });
});

describe("buildDecisionOriginCommands", () => {
  it("updates an origin already on the decisions port", () => {
    expect(
      buildDecisionOriginCommands(
        "step-1",
        { id: "origin-1", to_node: "step-1", to_port: "decisions" },
        artifact("art-2"),
      ),
    ).toEqual([
      {
        kind: "update_origin",
        origin_id: "origin-1",
        update: { value: artifact("art-2"), source_card_ids: null },
      },
    ]);
  });

  it("adds a cardless origin when the port has none", () => {
    const added = buildDecisionOriginCommands(
      "step-1",
      { id: "origin-other", to_node: "step-1", to_port: "items" },
      artifact("art-2"),
      () => "origin-new",
    );
    expect(added).toEqual([
      {
        kind: "add_origin",
        origin: {
          id: "origin-new",
          to_node: "step-1",
          to_port: "decisions",
          to_plug: null,
          value: artifact("art-2"),
          source_card_ids: null,
          collection_mode: "direct",
          conversion_path: [],
        },
      },
    ]);
    expect(
      buildDecisionOriginCommands(
        "step-1",
        null,
        artifact("art-2"),
        () => "origin-2",
      ),
    ).toMatchObject([{ kind: "add_origin", origin: { id: "origin-2" } }]);
  });
});

describe("buildDecidedPinsForOverlay", () => {
  const rows = [
    { seat_id: "a", name: "Alpha", longitude: 1, latitude: 2 },
    { seat_id: "b", name: "Beta", longitude: 3, latitude: 4 },
    { seat_id: "c", name: "Gamma", longitude: 5, latitude: 6 },
    { seat_id: "d", name: "Delta", longitude: null, latitude: null },
    { seat_id: "e", name: "Echo", longitude: 7, latitude: 8 },
  ];

  function queue(activeKey: string | null = null) {
    return buildDecisionQueueRows(
      table(rows),
      config(),
      state({
        activeKey,
        committed: {
          a: decision("a", { lon: 11, lat: 12 }),
          b: decision("b", { status: "rejected", lon: 3, lat: 4 }),
          d: decision("d", { status: "edited" }),
        },
        drafts: {
          e: {
            key: "e",
            status: "picked",
            pickedCandidate: null,
            lon: 21,
            lat: 22,
            note: null,
            fieldOverrides: {},
            basedOnHash: "hash",
            dirty: true,
          },
        },
      }),
    ).items;
  }

  it("places every decided record but the one in hand", () => {
    const items = queue("c");
    expect(buildDecidedPinsForOverlay(items, "c")).toEqual([
      { key: "a", lon: 11, lat: 12, status: "approved", label: "Alpha" },
      { key: "e", lon: 21, lat: 22, status: "picked", label: "Echo" },
    ]);
  });

  it("leaves out undecided records, rejections, and pins without coordinates", () => {
    expect(
      buildDecidedPinsForOverlay(queue(), null).map((pin) => pin.key),
    ).toEqual(["a", "e"]);
  });

  it("holds nothing when the queue is empty", () => {
    expect(buildDecidedPinsForOverlay([], null)).toEqual([]);
  });
});

describe("suggestDecisionColumns", () => {
  it("reads the usual names from ids and titles alike", () => {
    expect(suggestDecisionColumns(COLUMNS)).toEqual({
      key_column: "seat_id",
      lon_column: "longitude",
      lat_column: "latitude",
      label_column: "name",
    });
  });

  it("takes an id column, then any _id column, then the first column", () => {
    const byTitle: TablePayloadColumn[] = [
      { id: "c1", title: "Seat ID", value_type: "text" },
      { id: "c2", title: "Name", value_type: "text" },
    ];
    expect(suggestDecisionColumns(byTitle).key_column).toBe("c1");
    const bySuffix: TablePayloadColumn[] = [
      { id: "place_name", title: "Place name", value_type: "text" },
      { id: "ward_id", title: "Ward", value_type: "text" },
    ];
    expect(suggestDecisionColumns(bySuffix).key_column).toBe("ward_id");
    const unnamed: TablePayloadColumn[] = [
      { id: "first", title: "First", value_type: "text" },
      { id: "second", title: "Second", value_type: "text" },
    ];
    expect(suggestDecisionColumns(unnamed)).toEqual({
      key_column: "first",
      label_column: "second",
    });
  });

  it("only reads a coordinate from a numeric column, and prefers the plain name", () => {
    const columns: TablePayloadColumn[] = [
      { id: "seat_id", title: "Seat", value_type: "text" },
      { id: "x", title: "X", value_type: "text" },
      { id: "coord_lon", title: "Coord lon", value_type: "number" },
      { id: "lon", title: "Decided longitude", value_type: "number" },
      { id: "lat", title: "Decided latitude", value_type: "number" },
      { id: "place_name", title: "Place name", value_type: "text" },
    ];
    expect(suggestDecisionColumns(columns)).toEqual({
      key_column: "seat_id",
      lon_column: "lon",
      lat_column: "lat",
      label_column: "place_name",
    });
  });

  it("never names the identity or a coordinate as the label", () => {
    const columns: TablePayloadColumn[] = [
      { id: "name", title: "Name", value_type: "text" },
      { id: "longitude", title: "Longitude", value_type: "number" },
    ];
    expect(suggestDecisionColumns(columns)).toEqual({
      key_column: "name",
      lon_column: "longitude",
      label_column: undefined,
    });
  });

  it("suggests nothing at all for a table with no columns", () => {
    expect(suggestDecisionColumns([])).toEqual({});
  });
});

describe("sourceRowIndex tracking", () => {
  it("tracks exact 0-based source row indices in single_row and candidate_groups modes", () => {
    const rows = [
      { seat_id: "g1", name: "First", source: "ocr_a" },
      { seat_id: "g2", name: "Second", source: "ocr_a" },
      { seat_id: "g1", name: "First alt", source: "ocr_b" },
    ];
    const result = buildDecisionQueueRows(
      table(rows),
      config({ mode: "candidate_groups", candidateSourceColumn: "source" }),
      state({
        committed: {
          g1: decision("g1", { status: "picked", pickedCandidate: "ocr_b" }),
        },
      }),
    );
    expect(result.items[0]).toMatchObject({
      key: "g1",
      sourceRowIndex: 2,
      sourceRowIndices: [0, 2],
    });
    expect(result.items[1]).toMatchObject({
      key: "g2",
      sourceRowIndex: 1,
      sourceRowIndices: [1],
    });
  });
});

describe("findSafeKeyColumn", () => {
  it("uses the reference identity and seat label on a ranked match result", () => {
    const cols = [
      "match_id",
      "match_status",
      "seat_raw",
      "candidate_id",
      "reference_id",
    ].map((id) => ({ id, title: id, value_type: "text" }));
    expect(suggestDecisionColumns(cols)).toMatchObject({
      key_column: "reference_id",
      label_column: "seat_raw",
    });
    expect(findSafeKeyColumn(cols)).toBe("reference_id");
  });
  it("skips ordinal match_id on table.match_places outputs and picks unique ref_key", () => {
    const cols: TablePayloadColumn[] = [
      { id: "match_id", title: "Match ID", value_type: "integer" },
      { id: "match_status", title: "Status", value_type: "text" },
      { id: "ref_key", title: "Reference key", value_type: "text" },
      { id: "seat_name", title: "Settlement", value_type: "text" },
      { id: "ocr_wkt", title: "Geometry", value_type: "text" },
    ];
    const rows = [
      {
        match_id: 1,
        match_status: "matched",
        ref_key: "G-17",
        seat_name: "с. Городище",
        ocr_wkt: "POINT (29.8 54.25)",
      },
      {
        match_id: 2,
        match_status: "matched",
        ref_key: "G-39",
        seat_name: "с. Городище",
        ocr_wkt: "POINT (29.97 54.20)",
      },
    ];
    expect(findSafeKeyColumn(cols, rows)).toBe("ref_key");
  });

  it("returns null when no safe column has unique row keys", () => {
    const cols: TablePayloadColumn[] = [
      { id: "match_id", title: "Match ID", value_type: "integer" },
      { id: "match_score", title: "Score", value_type: "number" },
      { id: "seat_name", title: "Settlement", value_type: "text" },
      { id: "wkt", title: "Geometry", value_type: "text" },
    ];
    const rows = [
      {
        match_id: 1,
        match_score: 1,
        seat_name: "с. Городище",
        wkt: "POINT (29.8 54.25)",
      },
      {
        match_id: 2,
        match_score: 1,
        seat_name: "с. Городище",
        wkt: "POINT (29.97 54.20)",
      },
    ];
    expect(findSafeKeyColumn(cols, rows)).toBeNull();
  });
});

describe("buildInlineDecisionInsertCommands", () => {
  it("adds the companion ranking without redirecting its existing consumers", () => {
    const commands = buildInlineDecisionInsertCommands({
      newNode: {
        id: "review",
        kind: "builtin",
        operator_id: "table.apply_decisions",
        operator_version: 1,
        position: { x: 200, y: 100 },
        config: { key_column: "reference_id" },
        input_plugs: [],
        artifact_type_bindings: [],
      },
      sourceNodeId: "match",
      sourcePort: "matched",
      candidatesPort: "alternatives",
      existingEdges: [
        {
          id: "other",
          source: "match",
          sourcePort: "alternatives",
          target: "export",
          targetPort: "table",
        },
      ],
    });
    expect(commands).toMatchObject([
      { kind: "add_node" },
      { kind: "add_edge", edge: { from_port: "matched", to_port: "items" } },
      {
        kind: "add_edge",
        edge: { from_port: "alternatives", to_port: "candidates" },
      },
    ]);
  });
  it("inserts the step inline and rewires downstream edges onto resolved", () => {
    let seq = 0;
    const commands = buildInlineDecisionInsertCommands({
      newNode: {
        id: "decide-1",
        kind: "builtin",
        operator_id: "table.apply_decisions",
        operator_version: 1,
        position: { x: 200, y: 100 },
        config: { key_column: "ref_key" },
        input_plugs: [],
        artifact_type_bindings: [],
      },
      sourceNodeId: "match-1",
      sourcePort: "matched",
      existingEdges: [
        {
          id: "e-to-feat",
          source: "match-1",
          sourcePort: "matched",
          target: "feat-1",
          targetPort: "table",
          targetOperatorId: "gis.table.to_features",
        },
        {
          id: "e-other",
          source: "other-1",
          sourcePort: "table",
          target: "feat-2",
          targetPort: "table",
          targetOperatorId: "gis.table.to_features",
        },
      ],
      createId: () => String(++seq),
    });

    expect(commands.map((c) => c.kind)).toEqual([
      "add_node",
      "add_edge",
      "remove_edges",
      "add_edge",
    ]);
    expect(commands[1]).toMatchObject({
      kind: "add_edge",
      edge: {
        from_node: "match-1",
        from_port: "matched",
        to_node: "decide-1",
        to_port: "items",
      },
    });
    expect(commands[2]).toEqual({
      kind: "remove_edges",
      edge_ids: ["e-to-feat"],
    });
    expect(commands[3]).toMatchObject({
      kind: "add_edge",
      edge: {
        from_node: "decide-1",
        from_port: "resolved",
        to_node: "feat-1",
        to_port: "table",
      },
    });
  });
});

describe("cheapDownstreamTargets", () => {
  it("never schedules a GeoNames lookup downstream of saved decisions", () => {
    const id = "gis.geonames.lookup@1";
    const plan = cheapDownstreamTargets(
      "decide",
      [
        { id: "decide", hasRequiredServiceInput: false },
        { id, hasRequiredServiceInput: false, hasHttpEgress: true },
      ],
      [{ source: "decide", target: id }],
    );
    expect(plan).toMatchObject({
      allCheap: false,
      leafTargetIds: [],
      closureIds: ["decide", id],
    });
  });
  it("blocks automatic refresh when a map also consumes a networked branch or Graph call", () => {
    for (const extra of [{ hasHttpEgress: true }, { callsGraph: true }]) {
      const plan = cheapDownstreamTargets(
        "decide",
        [
          { id: "decide", hasRequiredServiceInput: false },
          { id: "map", hasRequiredServiceInput: false },
          { id: "feed", hasRequiredServiceInput: false, ...extra },
        ],
        [
          { source: "decide", target: "map" },
          { source: "feed", target: "map" },
        ],
      );
      expect(plan).toMatchObject({
        allCheap: false,
        leafTargetIds: [],
        closureIds: ["decide", "map"],
      });
    }
  });

  it("marks deterministic GIS/table downstream pipelines as cheap and returns leaf targets", () => {
    const plan = cheapDownstreamTargets(
      "decide",
      [
        { id: "decide", hasRequiredServiceInput: false },
        { id: "features", hasRequiredServiceInput: false },
        { id: "layer", hasRequiredServiceInput: false },
        { id: "map", hasRequiredServiceInput: false },
        { id: "translit", hasRequiredServiceInput: false },
      ],
      [
        { source: "decide", target: "features" },
        { source: "features", target: "layer" },
        { source: "layer", target: "map" },
        { source: "decide", target: "translit" },
      ],
    );
    expect(plan).toEqual({
      leafTargetIds: ["translit", "map"],
      closureIds: ["decide", "features", "translit", "layer", "map"],
      allCheap: true,
      hasDownstream: true,
    });
  });

  it("marks pipelines with any downstream service-backed node as not cheap", () => {
    const plan = cheapDownstreamTargets(
      "decide",
      [
        { id: "decide", hasRequiredServiceInput: false },
        { id: "extract", hasRequiredServiceInput: true },
      ],
      [{ source: "decide", target: "extract" }],
    );
    expect(plan).toEqual({
      leafTargetIds: [],
      closureIds: ["decide", "extract"],
      allCheap: false,
      hasDownstream: true,
    });
  });
});

describe("proposed and handback buckets", () => {
  const PROPOSAL_EVIDENCE: ProposalEvidence = {
    summary: "GeoNames match for the OCR reading",
    confidence: 0.86,
    sources: [{ kind: "candidate", label: "GeoNames 12345" }],
  };
  const CONTEXT: InspectionContext = {
    graph_id: "graph-1",
    view_id: "view-1",
    view_title: "Historical sources",
    active_pane_id: "pane-a",
    panes: [
      {
        pane_id: "pane-a",
        candidates: null,
        filters: [],
        selection: null,
        viewport: null,
      },
    ],
  };

  const rows = [
    {
      seat_id: "prop",
      name: "Proposed",
      source: "ocr",
      longitude: 1,
      latitude: 2,
    },
    {
      seat_id: "prop",
      name: "Proposed alt",
      source: "geonames",
      longitude: 9,
      latitude: 9,
    },
    { seat_id: "back", name: "Handed back", longitude: 3, latitude: 4 },
    { seat_id: "gold", name: "Gold", longitude: 5, latitude: 6 },
    { seat_id: "open", name: "Open", longitude: 7, latitude: 8 },
  ];

  function queueWith(
    committed: Record<string, RecordDecision>,
    drafts: Record<string, RecordDraft> = {},
  ) {
    return buildDecisionQueueRows(
      table(rows),
      config({ mode: "candidate_groups", candidateSourceColumn: "source" }),
      state({ committed, drafts }),
    );
  }

  it("counts proposed and handback separately from verified and pending", () => {
    const hashOf = (...keys: string[]) =>
      computeRowSnapshotHash(
        rows.filter((row) => keys.includes(String(row.seat_id))),
      );
    const queue = queueWith({
      prop: decision("prop", {
        status: "proposed",
        pickedCandidate: "geonames",
        lon: 9,
        lat: 9,
        evidence: PROPOSAL_EVIDENCE,
        inspectionContext: CONTEXT,
        decidedBy: "agent",
        basedOnHash: hashOf("prop"),
      }),
      back: decision("back", {
        status: "handback",
        note: "check p. 4",
        basedOnHash: hashOf("back"),
      }),
      gold: decision("gold", {
        status: "approved",
        basedOnHash: hashOf("gold"),
      }),
    });
    expect(queue.counts).toEqual({
      pending: 1,
      proposed: 1,
      handback: 1,
      verified: 1,
      rejected: 0,
      newData: 0,
      all: 4,
    });
    expect(queue.items.map((item) => [item.key, decisionBucket(item)])).toEqual(
      [
        ["prop", "proposed"],
        ["back", "handback"],
        ["gold", "verified"],
        ["open", "pending"],
      ],
    );
    expect(filterItems(queue.items, "proposed", "").map((i) => i.key)).toEqual([
      "prop",
    ]);
    expect(filterItems(queue.items, "handback", "").map((i) => i.key)).toEqual([
      "back",
    ]);
    // Never verified, never plain pending.
    expect(filterItems(queue.items, "verified", "").map((i) => i.key)).toEqual([
      "gold",
    ]);
    expect(filterItems(queue.items, "pending", "").map((i) => i.key)).toEqual([
      "open",
    ]);
  });

  it("previews the proposed pin, candidate, and field overrides in Review", () => {
    const queue = queueWith({
      prop: decision("prop", {
        status: "proposed",
        pickedCandidate: "geonames",
        lon: 9,
        lat: 9,
        fieldOverrides: { name: "Geo name corrected" },
        evidence: PROPOSAL_EVIDENCE,
        inspectionContext: CONTEXT,
      }),
    });
    const item = queue.items.find((entry) => entry.key === "prop");
    expect(item?.effectivePin).toEqual({ lon: 9, lat: 9 });
    expect(item?.effectiveLon).toBe(9);
    expect(item?.effectiveLat).toBe(9);
    // The proposed candidate's row is the base row, so its cells preview.
    expect(item?.baseRow).toMatchObject({
      name: "Proposed alt",
      source: "geonames",
    });
    expect(item?.decision?.pickedCandidate).toBe("geonames");
    expect(lookupCell(item?.baseRow, item?.decision, "name")).toBe(
      "Geo name corrected",
    );
    expect(item?.decision?.evidence).toEqual(PROPOSAL_EVIDENCE);
    expect(item?.decision?.inspectionContext).toEqual(CONTEXT);
    // The proposed pin also shows on the map overlay as the active pin and
    // the picked candidate among the pins.
    const overlay = buildMapEditOverlayForItem(item!, "select", null, {
      onToolModeChange: () => {},
      onMoveOrDropPin: () => {},
    });
    expect(overlay.activePin).toEqual({ lon: 9, lat: 9 });
    expect(overlay.candidates).toEqual([
      expect.objectContaining({ id: "ocr", selected: false }),
      expect.objectContaining({ id: "geonames", selected: true }),
    ]);
    // ...and as a decided pin once another record is in hand; rejected stays off.
    const pins = buildDecidedPinsForOverlay(queue.items, "gold");
    expect(pins).toEqual([
      {
        key: "prop",
        lon: 9,
        lat: 9,
        status: "proposed",
        label: "Geo name corrected",
      },
    ]);
  });

  it("a handback shows its note and state, and keeps its pin", () => {
    const queue = queueWith({
      back: decision("back", {
        status: "handback",
        note: "check p. 4",
        lon: 3,
        lat: 4,
      }),
    });
    const item = queue.items.find((entry) => entry.key === "back");
    expect(decisionBucket(item!)).toBe("handback");
    expect(item?.decision).toMatchObject({
      status: "handback",
      note: "check p. 4",
    });
    expect(item?.effectivePin).toEqual({ lon: 3, lat: 4 });
  });

  it("transitions cleanly when a proposal is accepted, corrected, rejected, or handed back", () => {
    const edit = state({
      committed: {
        prop: decision("prop", {
          status: "proposed",
          pickedCandidate: "geonames",
          lon: 9,
          lat: 9,
          evidence: PROPOSAL_EVIDENCE,
          inspectionContext: CONTEXT,
        }),
      },
    });

    const apply = (action: Parameters<typeof reduceSharedEdit>[1]) =>
      runEffectReducer(reduceSharedEdit, edit, action).state;

    // Accepted: proposed -> approved, evidence and context preserved.
    const accepted = buildDecisionQueueRows(
      table(rows),
      config({ mode: "candidate_groups", candidateSourceColumn: "source" }),
      apply({ type: "approve_current", key: "prop", basedOnHash: "hash" }),
    );
    expect(decisionBucket(accepted.items[0]!)).toBe("verified");
    expect(accepted.items[0]?.decision).toMatchObject({
      status: "approved",
      evidence: PROPOSAL_EVIDENCE,
      inspectionContext: CONTEXT,
    });

    // Corrected: proposed -> edited with the field override kept.
    const corrected = buildDecisionQueueRows(
      table(rows),
      config({ mode: "candidate_groups", candidateSourceColumn: "source" }),
      apply({
        type: "edit_field",
        key: "prop",
        columnId: "name",
        value: "Human name",
        basedOnHash: "hash",
      }),
    );
    const correctedItem = corrected.items[0]!;
    expect(correctedItem.decision?.status).toBe("edited");
    expect(correctedItem.decision?.evidence).toEqual(PROPOSAL_EVIDENCE);
    expect(correctedItem.isDirty).toBe(true);
    // A correction of a saved proposal is work in hand on a decided record:
    // it stays in the verified bucket (like any saved decision with a draft)
    // and carries the dirty mark until saved.
    expect(decisionBucket(correctedItem)).toBe("verified");

    // Rejected: proposed -> rejected, and off the map pins.
    const rejected = buildDecisionQueueRows(
      table(rows),
      config({ mode: "candidate_groups", candidateSourceColumn: "source" }),
      apply({ type: "reject", key: "prop", basedOnHash: "hash" }),
    );
    expect(decisionBucket(rejected.items[0]!)).toBe("rejected");
    expect(
      buildDecidedPinsForOverlay(rejected.items, "gold").map((pin) => pin.key),
    ).toEqual([]);

    // Handed back: proposed -> handback with the guidance note.
    const handed = buildDecisionQueueRows(
      table(rows),
      config({ mode: "candidate_groups", candidateSourceColumn: "source" }),
      apply({
        type: "hand_back",
        key: "prop",
        note: "verify against the register",
        basedOnHash: "hash",
      }),
    );
    expect(decisionBucket(handed.items[0]!)).toBe("handback");
    expect(handed.items[0]?.decision).toMatchObject({
      status: "handback",
      note: "verify against the register",
      evidence: PROPOSAL_EVIDENCE,
    });
  });
});
