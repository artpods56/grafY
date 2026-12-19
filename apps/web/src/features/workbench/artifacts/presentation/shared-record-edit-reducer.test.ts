import { describe, expect, it } from "vitest";

import { runEffectReducer } from "@/lib/state/effect-reducer";

import {
  INITIAL_SHARED_EDIT_STATE,
  decisionsFromResponse,
  dirtyDecisionKeys,
  effectiveDecisionForKey,
  isVerifiedDecisionStatus,
  reduceSharedEdit,
  sameDecision,
  type InspectionContext,
  type ProposalEvidence,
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
    pickedCandidateSource: null,
    lon: null,
    lat: null,
    note: null,
    fieldOverrides: {},
    basedOnHash: "hash-1",
    evidence: null,
    inspectionContext: null,
    decidedBy: "ada",
    decidedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

const SAMPLE_EVIDENCE: ProposalEvidence = {
  summary: "GeoNames match for the OCR reading",
  confidence: 0.86,
  sources: [
    {
      kind: "source_region",
      label: "Scan p. 3",
      page: 3,
      region: { x: 10, y: 20, width: 100, height: 40 },
      quote: "с. Городище",
    },
    { kind: "candidate", label: "GeoNames 12345", candidate_id: "geonames" },
    { kind: "external", label: "OpenStreetMap", url: "https://osm.org/12345" },
  ],
};

const SAMPLE_CONTEXT: InspectionContext = {
  graph_id: "graph-1",
  view_id: "view-1",
  view_version: "3",
  view_title: "Historical sources",
  active_pane_id: "pane-a",
  captured_at: "2026-12-01T00:00:00Z",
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

function apply(state: SharedEditState, action: SharedEditAction) {
  return runEffectReducer(reduceSharedEdit, state, action);
}

const HASH = "hash-1";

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
      candidateSource: "related",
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
      pickedCandidateSource: "related",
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
      candidateSource: "group",
      key: "12",
      candidateId: "geonames",
      lon: 30.1,
      lat: 54.2,
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "12")).toMatchObject({
      status: "picked",
      pickedCandidate: "geonames",
      pickedCandidateSource: "group",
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
      pickedCandidateSource: "group",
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
          pickedCandidateSource: null,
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
          pickedCandidateSource: null,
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
          pickedCandidateSource: null,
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

  it("retains a draft when the remote deleted that key", () => {
    const state: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      baseArtifactId: "decisions-1",
      committed: { "12": decision({ key: "12" }) },
      drafts: {
        "12": {
          key: "12",
          status: "edited",
          pickedCandidate: null,
          pickedCandidateSource: null,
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
    expect(next.state.drafts).toEqual(state.drafts);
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
          pickedCandidateSource: null,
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
          pickedCandidateSource: null,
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
    expect(effectiveDecisionForKey(next, "stay")).toEqual(
      decision({ key: "stay" }),
    );
    expect(effectiveDecisionForKey(next, "gone")).toBeNull();
    expect(dirtyDecisionKeys(next)).toEqual(["gone"]);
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

  it.each(["constructor", "__proto__"])(
    "submits a producer key named %s",
    (key) => {
      const edited = apply(INITIAL_SHARED_EDIT_STATE, {
        type: "approve_current",
        key,
        basedOnHash: HASH,
      }).state;
      expect(effectiveDecisionForKey(edited, key)?.status).toBe("approved");
      expect(
        apply(edited, { type: "commit_requested" }).effects[0]?.changes[0]?.key,
      ).toBe(key);
    },
  );

  it("submits a delta and clears drafts that the save echoed", () => {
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
        kind: "submit_decisions",
        baseArtifactId: null,
        resetKeys: [],
        changes: [
          expect.objectContaining({
            key: "12",
            status: "edited",
            fieldOverrides: { name: "Mohylew" },
          }),
        ],
      },
    ]);
    const again = apply(requested.state, { type: "commit_requested" });
    expect(again.effects).toEqual([]);

    const saved = requested.effects[0]?.changes[0];
    if (!saved) throw new Error("expected a saved decision");
    const succeeded = apply(requested.state, {
      type: "commit_succeeded",
      artifactId: "decisions-9",
      saved: {
        "12": { ...saved, decidedBy: null, decidedAt: "2026-02-01T00:00:00Z" },
      },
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

describe("isVerifiedDecisionStatus", () => {
  it("holds only for the human-verified statuses", () => {
    for (const status of [
      "approved",
      "picked",
      "manual_pin",
      "edited",
    ] as const) {
      expect(isVerifiedDecisionStatus(status)).toBe(true);
    }
    expect(isVerifiedDecisionStatus("rejected")).toBe(false);
    expect(isVerifiedDecisionStatus("proposed")).toBe(false);
    expect(isVerifiedDecisionStatus("handback")).toBe(false);
  });
});

it("reads the exact candidate ID and its source from the server", () => {
  const decisions = decisionsFromResponse([
    {
      record_key: "a",
      decision_status: "picked",
      picked_candidate: "related:x",
      picked_candidate_source: "related",
      based_on_hash: HASH,
      decided_by: "Ada",
      decided_at: "2026-01-01",
      needs_review: false,
    },
  ]);
  expect(decisions.a).toMatchObject({
    key: "a",
    pickedCandidate: "related:x",
    pickedCandidateSource: "related",
    basedOnHash: HASH,
  });
});

describe("proposed and handback decisions", () => {
  function proposedState(): SharedEditState {
    return {
      ...INITIAL_SHARED_EDIT_STATE,
      committed: {
        "12": decision({
          key: "12",
          status: "proposed",
          pickedCandidate: "geonames",
          pickedCandidateSource: "group",
          lon: 30.1,
          lat: 54.2,
          note: "agent note",
          evidence: SAMPLE_EVIDENCE,
          inspectionContext: SAMPLE_CONTEXT,
          decidedBy: "agent",
        }),
      },
    };
  }

  it("approve_current promotes a proposal to approved and preserves evidence and context", () => {
    const state = apply(proposedState(), {
      type: "approve_current",
      key: "12",
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "12")).toMatchObject({
      status: "approved",
      pickedCandidate: "geonames",
      pickedCandidateSource: "group",
      evidence: SAMPLE_EVIDENCE,
      inspectionContext: SAMPLE_CONTEXT,
    });
  });

  it("correcting a proposal with edit_field, set_pin or pick_candidate keeps its evidence", () => {
    for (const action of [
      {
        type: "edit_field",
        key: "12",
        columnId: "name",
        value: "Mohylew",
        basedOnHash: HASH,
      },
      { type: "set_pin", key: "12", lon: 31, lat: 55, basedOnHash: HASH },
      {
        type: "pick_candidate",
        candidateSource: "group",
        key: "12",
        candidateId: "osm",
        lon: 32,
        lat: 56,
        basedOnHash: HASH,
      },
      { type: "set_note", key: "12", note: "human note", basedOnHash: HASH },
      { type: "reject", key: "12", basedOnHash: HASH },
    ] as const) {
      const state = apply(proposedState(), action).state;
      const next = effectiveDecisionForKey(state, "12");
      expect(next?.evidence).toEqual(SAMPLE_EVIDENCE);
      expect(next?.inspectionContext).toEqual(SAMPLE_CONTEXT);
    }
    const edited = apply(proposedState(), {
      type: "edit_field",
      key: "12",
      columnId: "name",
      value: "Mohylew",
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(edited, "12")).toMatchObject({
      status: "edited",
      fieldOverrides: { name: "Mohylew" },
    });
    const rejected = apply(proposedState(), {
      type: "reject",
      key: "12",
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(rejected, "12")?.status).toBe("rejected");
  });

  it("hand_back transitions to handback with the trimmed guidance note", () => {
    const state = apply(proposedState(), {
      type: "hand_back",
      key: "12",
      note: "  re-check the scan, p. 4  ",
      basedOnHash: HASH,
    }).state;
    const next = effectiveDecisionForKey(state, "12");
    expect(next).toMatchObject({
      status: "handback",
      note: "re-check the scan, p. 4",
      evidence: SAMPLE_EVIDENCE,
      inspectionContext: SAMPLE_CONTEXT,
    });
    expect(dirtyDecisionKeys(state)).toEqual(["12"]);
  });

  it("hand_back with a blank note keeps the record's existing note", () => {
    const state = apply(proposedState(), {
      type: "hand_back",
      key: "12",
      note: "   ",
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "12")).toMatchObject({
      status: "handback",
      note: "agent note",
    });
  });

  it("hand_back from no decision seeds a fresh handback draft", () => {
    const state = apply(INITIAL_SHARED_EDIT_STATE, {
      type: "hand_back",
      key: "9",
      note: "try again",
      basedOnHash: HASH,
    }).state;
    expect(effectiveDecisionForKey(state, "9")).toMatchObject({
      status: "handback",
      note: "try again",
      evidence: null,
      inspectionContext: null,
    });
  });

  it("a handback draft retains evidence and the inspection context until saved", () => {
    const state = apply(proposedState(), {
      type: "hand_back",
      key: "12",
      note: "fix",
      basedOnHash: HASH,
    }).state;
    const requested = apply(state, { type: "commit_requested" });
    expect(requested.effects[0]?.changes[0]).toMatchObject({
      status: "handback",
      note: "fix",
      evidence: SAMPLE_EVIDENCE,
      inspectionContext: SAMPLE_CONTEXT,
    });
  });

  it("tracks reverting a committed decision as a dirty deletion until saved", () => {
    const start: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      committed: {
        a: decision({ key: "a" }),
        b: decision({ key: "b", status: "rejected" }),
      },
    };
    const reverted = apply(start, { type: "revert_decision", key: "a" }).state;
    expect(effectiveDecisionForKey(reverted, "a")).toBeNull();
    expect(dirtyDecisionKeys(reverted)).toEqual(["a"]);
    // Persisted baseline stays intact so discard_draft restores it and save omits it.
    expect(reverted.committed.a).toBeDefined();

    const requested = apply(reverted, { type: "commit_requested" });
    expect(requested.effects[0]).toMatchObject({
      changes: [],
      resetKeys: ["a"],
    });

    const saved = apply(requested.state, {
      type: "commit_succeeded",
      artifactId: "art-2",
      saved: { b: start.committed.b! },
    }).state;
    expect(dirtyDecisionKeys(saved)).toEqual([]);
    expect(saved.committed.a).toBeUndefined();
  });

  it("tracks pruning committed orphans as dirty deletions until saved", () => {
    const start: SharedEditState = {
      ...INITIAL_SHARED_EDIT_STATE,
      committed: {
        live: decision({ key: "live" }),
        orphan: decision({ key: "orphan" }),
      },
    };
    const pruned = apply(start, {
      type: "prune_orphans",
      liveKeys: ["live"],
    }).state;
    expect(effectiveDecisionForKey(pruned, "orphan")).toBeNull();
    expect(dirtyDecisionKeys(pruned)).toEqual(["orphan"]);

    const requested = apply(pruned, { type: "commit_requested" });
    expect(requested.effects[0]).toMatchObject({
      changes: [],
      resetKeys: ["orphan"],
    });
  });
});
