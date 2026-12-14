import { describe, expect, it } from "vitest";

import { runEffectReducer } from "@/lib/state/effect-reducer";

import {
  DECISION_AT_COL,
  DECISION_BASED_ON_COL,
  DECISION_BY_COL,
  DECISION_CANDIDATE_COL,
  DECISION_KEY_COL,
  DECISION_LAT_COL,
  DECISION_LON_COL,
  DECISION_NOTE_COL,
  DECISION_PATCH_COL,
  DECISION_STATUS_COL,
  INITIAL_SHARED_EDIT_STATE,
  computeRowSnapshotHash,
  decisionsFromTablePayload,
  decisionsToTablePayload,
  dirtyDecisionKeys,
  effectiveDecisionForKey,
  reduceSharedEdit,
  sameDecision,
  type RecordDecision,
  type SharedEditAction,
  type SharedEditState,
} from "./shared-record-edit-reducer";

function decision(
  overrides: Partial<RecordDecision> & Pick<RecordDecision, "key">,
): RecordDecision {
  return {
    status: "approved",
    pickedCandidate: null,
    lon: null,
    lat: null,
    note: null,
    fieldOverrides: {},
    basedOnHash: "hash-1",
    decidedBy: "ada",
    decidedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

function apply(state: SharedEditState, action: SharedEditAction) {
  return runEffectReducer(reduceSharedEdit, state, action);
}

const HASH = "hash-1";

describe("computeRowSnapshotHash", () => {
  it("hashes canonical JSON so object key order does not matter", () => {
    const forward = computeRowSnapshotHash([{ b: 1, a: "Ada" }]);
    const backward = computeRowSnapshotHash([{ a: "Ada", b: 1 }]);
    expect(forward).toBe(backward);
    expect(computeRowSnapshotHash([])).toBe(
      "4f53cda18c2baa0c0354bb5f9a3ecbe5ed12ab4d8e11ba873c2f11161202b945",
    );
    expect(computeRowSnapshotHash([{ name: "Ada" }])).toBe(
      "a9b7f9ce12106c612d9ec98c67c75bf58c052e2d85654a41bbdf6bf9dd2096d4",
    );
    expect(forward).not.toBe(computeRowSnapshotHash([{ a: "Ada", b: 2 }]));
    expect(computeRowSnapshotHash([{ a: 1 }, { a: 2 }])).not.toBe(
      computeRowSnapshotHash([{ a: 2 }, { a: 1 }]),
    );
  });
});

describe("decision table payload", () => {
  it("round-trips a table.data@1 payload sorted by record_key", () => {
    const decisions = {
      b: decision({
        key: "b",
        status: "manual_pin",
        lon: 30.6,
        lat: 53.9,
        note: "moved",
        fieldOverrides: { name: "Mohylew", souls: 12 },
        basedOnHash: "row-b",
      }),
      a: decision({
        key: "a",
        status: "picked",
        pickedCandidate: "geonames",
        basedOnHash: "row-a",
        decidedBy: null,
        decidedAt: "",
      }),
    };
    const payload = decisionsToTablePayload(decisions);
    expect(payload.columns.map((column) => column.id)).toEqual([
      DECISION_KEY_COL,
      DECISION_STATUS_COL,
      DECISION_CANDIDATE_COL,
      DECISION_LON_COL,
      DECISION_LAT_COL,
      DECISION_NOTE_COL,
      DECISION_PATCH_COL,
      DECISION_BASED_ON_COL,
      DECISION_BY_COL,
      DECISION_AT_COL,
    ]);
    expect(payload.rows.map((row) => row[DECISION_KEY_COL])).toEqual([
      "a",
      "b",
    ]);
    expect(payload.rows[1]?.[DECISION_PATCH_COL]).toEqual({
      name: "Mohylew",
      souls: 12,
    });
    expect(decisionsFromTablePayload(payload)).toEqual(decisions);
  });

  it("reads field overrides from a JSON string or an object", () => {
    const payload = decisionsToTablePayload({
      seat: decision({
        key: "seat",
        fieldOverrides: { name: "Mogilev" },
      }),
    });
    const [row] = payload.rows;
    if (!row) throw new Error("expected a row");
    const asText = {
      ...payload,
      rows: [
        {
          ...row,
          [DECISION_PATCH_COL]: JSON.stringify(row[DECISION_PATCH_COL]),
        },
      ],
    };
    expect(decisionsFromTablePayload(asText).seat?.fieldOverrides).toEqual({
      name: "Mogilev",
    });
    expect(
      decisionsFromTablePayload({
        rows: [{ [DECISION_KEY_COL]: "seat", [DECISION_STATUS_COL]: "nope" }],
      }),
    ).toEqual({});
  });
});

describe("reduceSharedEdit", () => {
  it("drops the field edits a new pick makes stale, and its old point", () => {
    let state = INITIAL_SHARED_EDIT_STATE;
    state = apply(state, {
      type: "set_pin",
      key: "12",
      lon: 30.2,
      lat: 54.3,
      basedOnHash: HASH,
    }).state;
    for (const [columnId, value] of [
      ["ocr_text", "Krakow"],
      ["note_col", "kept"],
    ] as const) {
      state = apply(state, {
        type: "edit_field",
        key: "12",
        columnId,
        value,
        basedOnHash: HASH,
      }).state;
    }
    state = apply(state, {
      type: "pick_candidate",
      key: "12",
      candidateId: "related:c2",
      lon: null,
      lat: null,
      basedOnHash: HASH,
      clearOverrides: ["ocr_text", "longitude"],
    }).state;
    expect(effectiveDecisionForKey(state, "12")).toMatchObject({
      status: "picked",
      pickedCandidate: "related:c2",
      lon: null,
      lat: null,
      fieldOverrides: { note_col: "kept" },
    });
  });

  it("picks, moves, edits, notes, rejects, and approves one key", () => {
    let state = INITIAL_SHARED_EDIT_STATE;
    state = apply(state, { type: "select_key", key: "12" }).state;
    state = apply(state, {
      type: "pick_candidate",
      key: "12",
      candidateId: "geonames",
      lon: 30.1,
      lat: 54.2,
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "12")).toMatchObject({
      status: "picked",
      pickedCandidate: "geonames",
      lon: 30.1,
      lat: 54.2,
    });

    state = apply(state, {
      type: "set_pin",
      key: "12",
      lon: 30.2,
      lat: 54.3,
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "12")).toMatchObject({
      status: "manual_pin",
      pickedCandidate: "geonames",
      lon: 30.2,
    });

    state = apply(state, {
      type: "edit_field",
      key: "12",
      columnId: "name",
      value: "Mohylew",
      basedOnHash: HASH,
    }).state;
    state = apply(state, {
      type: "set_note",
      key: "12",
      note: "checked",
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "12")).toMatchObject({
      status: "edited",
      note: "checked",
      fieldOverrides: { name: "Mohylew" },
    });
    expect(dirtyDecisionKeys(state)).toEqual(["12"]);

    state = apply(state, {
      type: "reject",
      key: "12",
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "12")?.status).toBe("rejected");
    state = apply(state, {
      type: "approve_current",
      key: "12",
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "12")?.status).toBe("approved");
  });

  it("keeps a draft when another key changes and conflicts when the same key does", () => {
    const local = decision({ key: "12", note: "mine", status: "edited" });
    const other = decision({ key: "47", note: "theirs" });
    const base = decision({ key: "12", note: "base" });
    const state: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      baseArtifactId: "decisions-1",
      activeKey: "12",
      committed: { "12": base, "47": decision({ key: "47", note: "old" }) },
      drafts: {
        "12": {
          key: "12",
          status: "edited",
          pickedCandidate: null,
          lon: null,
          lat: null,
          note: "mine",
          fieldOverrides: {},
          basedOnHash: HASH,
          dirty: true,
        },
      },
    };

    const quiet = apply(state, {
      type: "hydrate_remote",
      artifactId: "decisions-2",
      decisions: {
        "12": base,
        "47": other,
      },
    });
    expect(quiet.state.conflict).toBeNull();
    expect(quiet.state.drafts["12"]?.note).toBe("mine");
    expect(quiet.state.committed["47"]).toEqual(other);
    expect(sameDecision(quiet.state.committed["12"], base)).toBe(true);

    const collided = apply(quiet.state, {
      type: "hydrate_remote",
      artifactId: "decisions-3",
      decisions: { "12": local, "47": other, "9": decision({ key: "9" }) },
    });
    expect(collided.state.conflict).toEqual({ key: "12", theirs: local });
    expect(collided.state.drafts["12"]?.note).toBe("mine");

    const repeat = apply(collided.state, {
      type: "hydrate_remote",
      artifactId: "decisions-3",
      decisions: {},
    });
    expect(repeat.state).toBe(collided.state);
  });

  it("prefers the active key when two drafts collide", () => {
    const state: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      baseArtifactId: "decisions-1",
      activeKey: "m",
      committed: {
        a: decision({ key: "a", note: "old-a" }),
        m: decision({ key: "m", note: "old-m" }),
      },
      drafts: {
        a: {
          key: "a",
          status: "edited",
          pickedCandidate: null,
          lon: null,
          lat: null,
          note: "draft-a",
          fieldOverrides: {},
          basedOnHash: HASH,
          dirty: true,
        },
        m: {
          key: "m",
          status: "edited",
          pickedCandidate: null,
          lon: null,
          lat: null,
          note: "draft-m",
          fieldOverrides: {},
          basedOnHash: HASH,
          dirty: true,
        },
      },
    };
    const next = apply(state, {
      type: "hydrate_remote",
      artifactId: "decisions-2",
      decisions: {
        a: decision({ key: "a", note: "new-a" }),
        m: decision({ key: "m", note: "new-m" }),
      },
    });
    expect(next.state.conflict?.key).toBe("m");
    expect(next.state.drafts.a?.note).toBe("draft-a");
    expect(next.state.drafts.m?.note).toBe("draft-m");
  });

  it("drops a draft when the remote deleted that key", () => {
    const state: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      baseArtifactId: "decisions-1",
      committed: { "12": decision({ key: "12" }) },
      drafts: {
        "12": {
          key: "12",
          status: "edited",
          pickedCandidate: null,
          lon: null,
          lat: null,
          note: "mine",
          fieldOverrides: {},
          basedOnHash: HASH,
          dirty: true,
        },
      },
    };
    const next = apply(state, {
      type: "hydrate_remote",
      artifactId: "decisions-2",
      decisions: {},
    });
    expect(next.state.drafts).toEqual({});
    expect(next.state.conflict).toBeNull();
  });

  it("resolves a conflict by keeping the draft or taking theirs", () => {
    const theirs = decision({ key: "12", note: "theirs" });
    const state: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      conflict: { key: "12", theirs },
      committed: { "12": theirs },
      drafts: {
        "12": {
          key: "12",
          status: "edited",
          pickedCandidate: null,
          lon: null,
          lat: null,
          note: "mine",
          fieldOverrides: {},
          basedOnHash: HASH,
          dirty: true,
        },
      },
    };
    const kept = apply(state, {
      type: "resolve_conflict",
      choice: "keep_mine",
    });
    expect(kept.state.conflict).toBeNull();
    expect(kept.state.drafts["12"]?.note).toBe("mine");

    const taken = apply(state, {
      type: "resolve_conflict",
      choice: "use_theirs",
    });
    expect(taken.state.conflict).toBeNull();
    expect(taken.state.drafts["12"]).toBeUndefined();
    expect(effectiveDecisionForKey(taken.state, "12")?.note).toBe("theirs");
  });

  it("discards a draft and reverts a decision back to pending", () => {
    const committed = decision({ key: "12", note: "saved" });
    const state: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      activeKey: "12",
      committed: { "12": committed },
      drafts: {
        "12": {
          key: "12",
          status: "edited",
          pickedCandidate: null,
          lon: 1,
          lat: 2,
          note: "draft",
          fieldOverrides: { name: "X" },
          basedOnHash: HASH,
          dirty: true,
        },
      },
    };
    const discarded = apply(state, { type: "discard_draft", key: "12" }).state;
    expect(discarded.drafts).toEqual({});
    expect(effectiveDecisionForKey(discarded, "12")).toEqual(committed);

    const reverted = apply(discarded, {
      type: "revert_decision",
      key: "12",
    }).state;
    expect(effectiveDecisionForKey(reverted, "12")).toBeNull();
    expect(reverted.activeKey).toBe("12");
  });

  it("prunes decisions whose keys left the source table", () => {
    const state: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      activeKey: "gone",
      conflict: { key: "gone", theirs: decision({ key: "gone" }) },
      committed: {
        stay: decision({ key: "stay" }),
        gone: decision({ key: "gone" }),
      },
    };
    const next = apply(state, {
      type: "prune_orphans",
      liveKeys: ["stay"],
    }).state;
    expect(Object.keys(next.committed)).toEqual(["stay"]);
    expect(next.activeKey).toBeNull();
    expect(next.conflict).toBeNull();
  });

  it("refreshes basedOnHash when the reviewer keeps a decision over new data", () => {
    const state: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      committed: { "12": decision({ key: "12", basedOnHash: "old" }) },
    };
    const next = apply(state, {
      type: "accept_new_data_keep_decision",
      key: "12",
      basedOnHash: "new",
    }).state;
    expect(effectiveDecisionForKey(next, "12")?.basedOnHash).toBe("new");
    expect(dirtyDecisionKeys(next)).toEqual(["12"]);
    expect(next.committed["12"]?.basedOnHash).toBe("old");
  });

  it("persists the merged table and clears drafts that the save echoed", () => {
    const state = apply(INITIAL_SHARED_EDIT_STATE, {
      type: "edit_field",
      key: "12",
      columnId: "name",
      value: "Mohylew",
      basedOnHash: HASH,
    }).state;
    const requested = apply(state, { type: "commit_requested" });
    expect(requested.state.saving).toBe(true);
    expect(requested.effects).toEqual([
      {
        kind: "persist_decisions_table",
        derivedFromArtifactId: null,
        decisions: {
          "12": expect.objectContaining({
            key: "12",
            status: "edited",
            fieldOverrides: { name: "Mohylew" },
          }),
        },
      },
    ]);
    const again = apply(requested.state, { type: "commit_requested" });
    expect(again.effects).toEqual([]);

    const saved = requested.effects[0]?.decisions["12"];
    if (!saved) throw new Error("expected a saved decision");
    const succeeded = apply(requested.state, {
      type: "commit_succeeded",
      artifactId: "decisions-9",
      saved: { "12": { ...saved, decidedAt: "2026-02-01T00:00:00Z" } },
    });
    expect(succeeded.state.saving).toBe(false);
    expect(succeeded.state.baseArtifactId).toBe("decisions-9");
    expect(succeeded.state.drafts).toEqual({});
    expect(dirtyDecisionKeys(succeeded.state)).toEqual([]);

    const failed = apply(requested.state, {
      type: "commit_failed",
      message: "The room rejected the save.",
    });
    expect(failed.state.saving).toBe(false);
    expect(failed.state.saveError).toBe("The room rejected the save.");
    expect(failed.state.drafts["12"]?.dirty).toBe(true);
  });
});
