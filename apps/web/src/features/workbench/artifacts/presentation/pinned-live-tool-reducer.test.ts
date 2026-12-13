import { describe, expect, it } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import type { PaneSelection } from "./selection-tools";
import type {
  ParsedPlaceCandidates,
  PlaceCandidateRow,
} from "./place-candidates-model";
import {
  formatPinnedToolStatusLine,
  initialPinnedLiveToolState,
  pinnedLiveToolReducer,
  type PinnedLiveToolAction,
  type PinnedLiveToolEffect,
  type PinnedLiveToolState,
  type PinnedToolRef,
} from "./pinned-live-tool-reducer";

// --- fixtures ---------------------------------------------------------------

const GEO_TOOL = {
  toolNodeId: "node-geonames",
  toolTitle: "Look up place in GeoNames",
} satisfies PinnedToolRef;

type Invoke = Extract<PinnedLiveToolEffect, { kind: "invoke" }>;
type Cancel = Extract<PinnedLiveToolEffect, { kind: "cancel" }>;

function invokes(effects: readonly PinnedLiveToolEffect[]): Invoke[] {
  return effects.filter((effect): effect is Invoke => effect.kind === "invoke");
}

function cancels(effects: readonly PinnedLiveToolEffect[]): Cancel[] {
  return effects.filter((effect): effect is Cancel => effect.kind === "cancel");
}

const TABLE_REF: ArtifactRef = {
  artifact_id: "artifact-candidates",
  artifact_type: "geo.place_candidates",
  schema_version: 1,
};

function row(index: number): PlaceCandidateRow {
  return {
    index,
    pinIndex: index,
    id: `geonames:${index}`,
    label: `Городище ${index}`,
    source: "GeoNames",
    lon: 24 + index / 100,
    lat: 50 + index / 100,
    distanceKm: index / 2,
    matchedBy: "name",
    detail: null,
    attributes: {},
  };
}

function candidates(
  count: number,
  query: string | null = "Городище",
): ParsedPlaceCandidates {
  return {
    source: "GeoNames",
    query,
    near: null,
    rows: Array.from({ length: count }, (_unused, index) => row(index + 1)),
  };
}

function geoSelection(name: string): PaneSelection {
  return { kind: "geo-query", name, near: { lon: 24.9, lat: 50.5 } };
}

function selected(
  recordKey: string,
  overrides: {
    readonly label?: string;
    readonly signature?: string;
  } = {},
): PinnedLiveToolAction {
  const label = overrides.label ?? recordKey;
  return {
    type: "record_changed",
    recordKey,
    recordLabel: label,
    selection: geoSelection(label),
    selectionSignature: overrides.signature ?? `sig:${recordKey}`,
  };
}

function run(
  state: PinnedLiveToolState,
  ...actions: readonly PinnedLiveToolAction[]
): {
  readonly state: PinnedLiveToolState;
  readonly effects: PinnedLiveToolEffect[];
} {
  const effects: PinnedLiveToolEffect[] = [];
  let next = state;
  for (const action of actions) {
    next = pinnedLiveToolReducer(next, action, (effect) => {
      effects.push(effect);
    });
  }
  return { state: next, effects };
}

const pinned = initialPinnedLiveToolState(GEO_TOOL);

/** Pinned, with one call for `recordKey` already in flight. */
function loading(recordKey = "rec-1") {
  const started = run(pinned, selected(recordKey));
  if (started.state.phase.kind !== "loading") {
    throw new Error(`expected a call for ${recordKey}`);
  }
  return started;
}

function succeeded(
  requestId: number,
  recordKey: string,
  answer = candidates(3),
): PinnedLiveToolAction {
  return {
    type: "succeeded",
    requestId,
    recordKey,
    candidates: answer,
    artifactRef: TABLE_REF,
  };
}

function failed(
  requestId: number,
  recordKey: string,
  message: string,
  errorCode: string | null = null,
): PinnedLiveToolAction {
  return { type: "failed", requestId, recordKey, message, errorCode };
}

// --- the machine ------------------------------------------------------------

describe("pinnedLiveToolReducer", () => {
  it("starts idle, with nothing pinned and nothing to say", () => {
    const { state, effects } = run(initialPinnedLiveToolState());
    expect(state.phase).toEqual({ kind: "idle" });
    expect(state.pinned).toBeNull();
    expect(state.record).toBeNull();
    expect(state.hoveredCandidateId).toBeNull();
    expect(effects).toEqual([]);
  });

  it("pins a tool without a record on screen, and calls nothing", () => {
    const { state, effects } = run(initialPinnedLiveToolState(), {
      type: "pin_tool",
      ...GEO_TOOL,
    });
    expect(state.phase).toEqual({ kind: "idle" });
    expect(state.pinned).toEqual(GEO_TOOL);
    expect(effects).toEqual([]);
  });

  it("calls once for the first record a pinned tool sees, and says it is searching", () => {
    const { state, effects } = loading();
    expect(effects).toEqual([
      {
        kind: "invoke",
        requestId: 1,
        recordKey: "rec-1",
        recordLabel: "rec-1",
        toolNodeId: GEO_TOOL.toolNodeId,
        selection: geoSelection("rec-1"),
      },
    ]);
    expect(state.phase).toEqual({
      kind: "loading",
      requestId: 1,
      recordKey: "rec-1",
      recordLabel: "rec-1",
      toolNodeId: GEO_TOOL.toolNodeId,
      toolTitle: GEO_TOOL.toolTitle,
    });
    expect(formatPinnedToolStatusLine(state)).toBe(
      "Searching Look up place in GeoNames for rec-1…",
    );
  });

  it("calls for the record that was already on screen when the tool got pinned", () => {
    const { state, effects } = run(
      initialPinnedLiveToolState(),
      selected("rec-7", { label: "Городище" }),
      { type: "pin_tool", ...GEO_TOOL },
    );
    expect(state.phase.kind).toBe("loading");
    expect(effects).toEqual([
      {
        kind: "invoke",
        requestId: 1,
        recordKey: "rec-7",
        recordLabel: "Городище",
        toolNodeId: GEO_TOOL.toolNodeId,
        selection: geoSelection("Городище"),
      },
    ]);
  });

  it("cancels the call in flight when the pane moves to another record", () => {
    const first = loading("rec-1");
    const { state, effects } = run(first.state, selected("rec-2"));
    expect(effects).toEqual([
      { kind: "cancel", requestId: 1 },
      {
        kind: "invoke",
        requestId: 2,
        recordKey: "rec-2",
        recordLabel: "rec-2",
        toolNodeId: GEO_TOOL.toolNodeId,
        selection: geoSelection("rec-2"),
      },
    ]);
    if (state.phase.kind !== "loading") throw new Error("expected loading");
    expect(state.phase.requestId).toBe(2);
    expect(state.phase.recordKey).toBe("rec-2");
  });

  it("cancels each call of a rapid click-through and owes only the last", () => {
    const { state, effects } = run(
      pinned,
      selected("rec-1"),
      selected("rec-2"),
      selected("rec-3"),
    );
    expect(cancels(effects)).toEqual([
      { kind: "cancel", requestId: 1 },
      { kind: "cancel", requestId: 2 },
    ]);
    expect(invokes(effects).map((effect) => effect.requestId)).toEqual([
      1, 2, 3,
    ]);
    expect(invokes(effects).at(-1)?.recordKey).toBe("rec-3");
    if (state.phase.kind !== "loading") throw new Error("expected loading");
    expect(state.phase.requestId).toBe(3);
  });

  it("ignores an answer whose request was already replaced", () => {
    const two = run(pinned, selected("rec-1"), selected("rec-2")).state;
    const before = two.phase;
    const { state, effects } = run(two, succeeded(1, "rec-1"));
    expect(state).toBe(two);
    expect(state.phase).toBe(before);
    expect(effects).toEqual([]);
  });

  it("ignores an answer that names the record the pane has left", () => {
    const two = run(pinned, selected("rec-1"), selected("rec-2")).state;
    // The live request id, but the previous record: still not this pane's answer.
    const { state } = run(two, succeeded(2, "rec-1"));
    expect(state).toBe(two);
  });

  it("ignores a late failure for a replaced request or another record", () => {
    const two = run(pinned, selected("rec-1"), selected("rec-2")).state;
    expect(run(two, failed(1, "rec-1", "GeoNames is down")).state).toBe(two);
    expect(run(two, failed(2, "rec-1", "GeoNames is down")).state).toBe(two);
    if (two.phase.kind !== "loading") throw new Error("expected loading");
    expect(two.phase.requestId).toBe(2);
  });

  it("settles once: a second answer for the same request changes nothing", () => {
    const first = loading("rec-1");
    const ready = run(first.state, succeeded(1, "rec-1")).state;
    expect(run(ready, succeeded(1, "rec-1")).state).toBe(ready);
    expect(run(ready, failed(1, "rec-1", "too late")).state).toBe(ready);
  });

  it("opens a table when the answer has rows", () => {
    const first = loading("rec-1");
    const { state } = run(
      first.state,
      succeeded(1, "rec-1", candidates(3, "Городище")),
    );
    if (state.phase.kind !== "ready") throw new Error("expected ready");
    expect(state.phase.candidates.rows).toHaveLength(3);
    expect(state.phase.artifactRef).toEqual(TABLE_REF);
    expect(state.phase.recordLabel).toBe("rec-1");
    expect(state.phase.toolTitle).toBe(GEO_TOOL.toolTitle);
    expect(formatPinnedToolStatusLine(state)).toBe(
      "Look up place in GeoNames found 3 candidates for rec-1",
    );
  });

  it("phrases one candidate as one candidate", () => {
    const first = loading("rec-1");
    const { state } = run(first.state, succeeded(1, "rec-1", candidates(1)));
    expect(formatPinnedToolStatusLine(state)).toBe(
      "Look up place in GeoNames found 1 candidate for rec-1",
    );
  });

  it("is empty when the source answered with no candidates, and keeps the query", () => {
    const first = loading("rec-1");
    const { state } = run(
      first.state,
      succeeded(1, "rec-1", candidates(0, "Городище")),
    );
    if (state.phase.kind !== "empty") throw new Error("expected empty");
    expect(state.phase.query).toBe("Городище");
    expect(state.phase.recordKey).toBe("rec-1");
    expect(state.phase.toolNodeId).toBe(GEO_TOOL.toolNodeId);
    expect(formatPinnedToolStatusLine(state)).toBe(
      "No matches in Look up place in GeoNames for rec-1",
    );
  });

  it("calls a credit limit its own kind of failure", () => {
    const first = loading("rec-1");
    const { state } = run(
      first.state,
      failed(
        1,
        "rec-1",
        "GeoNames hourly credit limit reached for this account. Try again later.",
        "step_reported",
      ),
    );
    if (state.phase.kind !== "error") throw new Error("expected error");
    expect(state.phase.reason).toBe("rate_limit");
    expect(state.phase.message).toContain("hourly credit limit");
    expect(formatPinnedToolStatusLine(state)).toBe(
      "Look up place in GeoNames limit reached while searching for rec-1",
    );
  });

  it("keeps any other failure a plain failure", () => {
    const first = loading("rec-1");
    const { state } = run(
      first.state,
      failed(1, "rec-1", "Could not reach GeoNames", "provider_unavailable"),
    );
    if (state.phase.kind !== "error") throw new Error("expected error");
    expect(state.phase.reason).toBe("failed");
    expect(formatPinnedToolStatusLine(state)).toBe(
      "Look up place in GeoNames could not finish the search for rec-1",
    );
  });

  it("asks again on an explicit retry, even from its own answer", () => {
    const ready = run(loading("rec-1").state, succeeded(1, "rec-1")).state;
    const { state, effects } = run(ready, { type: "retry" });
    expect(invokes(effects).map((effect) => effect.requestId)).toEqual([2]);
    expect(cancels(effects)).toEqual([]);
    if (state.phase.kind !== "loading") throw new Error("expected loading");
    expect(state.phase.requestId).toBe(2);
  });

  it("retries a failure and cancels its own in-flight call to do it", () => {
    const inFlight = loading("rec-1").state;
    const { effects } = run(inFlight, { type: "retry" });
    expect(effects.map((effect) => effect.kind)).toEqual(["cancel", "invoke"]);
    expect(
      run(initialPinnedLiveToolState(), { type: "retry" }).effects,
    ).toEqual([]);
  });

  it("replays a re-emitted selection without a second call", () => {
    const ready = run(loading("rec-1").state, succeeded(1, "rec-1")).state;
    const { state, effects } = run(ready, selected("rec-1"));
    expect(state).toBe(ready);
    expect(effects).toEqual([]);
  });

  it("stays quiet while the same call is still in flight", () => {
    const inFlight = loading("rec-1").state;
    const { state, effects } = run(inFlight, selected("rec-1"));
    expect(state).toBe(inFlight);
    expect(effects).toEqual([]);
  });

  it("asks again when the same record's selection actually changed", () => {
    const ready = run(loading("rec-1").state, succeeded(1, "rec-1")).state;
    const { state, effects } = run(
      ready,
      selected("rec-1", { signature: "sig:rec-1|moved-pin" }),
    );
    expect(effects).toHaveLength(1);
    expect(invokes(effects).map((effect) => effect.requestId)).toEqual([2]);
    if (state.phase.kind !== "loading") throw new Error("expected loading");
    expect(state.phase.recordKey).toBe("rec-1");
  });

  it("asks again when the pane comes back to a record whose search failed", () => {
    const errored = run(
      loading("rec-1").state,
      failed(1, "rec-1", "Could not reach GeoNames", "provider_unavailable"),
    ).state;
    const away = run(errored, selected("rec-2")).state;
    const { effects } = run(away, selected("rec-1"));
    // The failed record was not left owed, so coming back asks again.
    expect(cancels(effects)).toEqual([{ kind: "cancel", requestId: 2 }]);
    expect(invokes(effects).map((effect) => effect.recordKey)).toEqual([
      "rec-1",
    ]);
  });

  it("points a newly pinned tool at the record on screen and cancels the old call", () => {
    const inFlight = loading("rec-1").state;
    const { state, effects } = run(inFlight, {
      type: "pin_tool",
      toolNodeId: "node-other",
      toolTitle: "Another lookup",
    });
    expect(effects).toEqual([
      { kind: "cancel", requestId: 1 },
      {
        kind: "invoke",
        requestId: 2,
        recordKey: "rec-1",
        recordLabel: "rec-1",
        toolNodeId: "node-other",
        selection: geoSelection("rec-1"),
      },
    ]);
    if (state.phase.kind !== "loading") throw new Error("expected loading");
    expect(state.phase.toolNodeId).toBe("node-other");
    expect(state.pinned).toEqual({
      toolNodeId: "node-other",
      toolTitle: "Another lookup",
    });
  });

  it("unpins: the call in flight is cancelled and the answer goes away", () => {
    const ready = run(loading("rec-1").state, succeeded(1, "rec-1")).state;
    const hovered = run(ready, {
      type: "hover_candidate",
      candidateId: "geonames:2",
    }).state;
    const inFlight = run(hovered, selected("rec-2")).state;
    const { state, effects } = run(inFlight, { type: "unpin_tool" });
    expect(effects).toEqual([{ kind: "cancel", requestId: 2 }]);
    expect(state.phase).toEqual({ kind: "idle" });
    expect(state.pinned).toBeNull();
    expect(state.hoveredCandidateId).toBeNull();
    expect(formatPinnedToolStatusLine(state)).toBe("");
    // The record is still the one on screen, so re-pinning calls for it at once.
    expect(run(state, { type: "pin_tool", ...GEO_TOOL }).effects).toEqual([
      {
        kind: "invoke",
        requestId: 3,
        recordKey: "rec-2",
        recordLabel: "rec-2",
        toolNodeId: GEO_TOOL.toolNodeId,
        selection: geoSelection("rec-2"),
      },
    ]);
  });

  it("clears the record: the answer goes with it and the call is cancelled", () => {
    const inFlight = loading("rec-1").state;
    const { state, effects } = run(inFlight, { type: "record_cleared" });
    expect(effects).toEqual([{ kind: "cancel", requestId: 1 }]);
    expect(state.phase).toEqual({ kind: "idle" });
    expect(state.record).toBeNull();
    expect(state.pinned).toEqual(GEO_TOOL);
    expect(formatPinnedToolStatusLine(state)).toBe("");
    expect(run(state, { type: "record_cleared" }).state).toBe(state);
  });

  it("returns to a cleared record with a fresh call", () => {
    const cleared = run(loading("rec-1").state, {
      type: "record_cleared",
    }).state;
    const { effects } = run(cleared, selected("rec-1"));
    expect(effects).toEqual([
      {
        kind: "invoke",
        requestId: 2,
        recordKey: "rec-1",
        recordLabel: "rec-1",
        toolNodeId: GEO_TOOL.toolNodeId,
        selection: geoSelection("rec-1"),
      },
    ]);
  });

  it("tracks the hovered row and drops it when the record changes", () => {
    const ready = run(loading("rec-1").state, succeeded(1, "rec-1")).state;
    const hovered = run(ready, {
      type: "hover_candidate",
      candidateId: "geonames:2",
    }).state;
    expect(hovered.hoveredCandidateId).toBe("geonames:2");
    // The same row named twice changes nothing at all.
    expect(
      run(hovered, { type: "hover_candidate", candidateId: "geonames:2" })
        .state,
    ).toBe(hovered);
    expect(
      run(hovered, { type: "hover_candidate", candidateId: null }).state
        .hoveredCandidateId,
    ).toBeNull();
    expect(run(hovered, selected("rec-2")).state.hoveredCandidateId).toBeNull();
    // A reload has new rows, so nothing is pointed at any more.
    expect(run(hovered, { type: "retry" }).state.hoveredCandidateId).toBeNull();
  });

  it("keeps a hover on the same record when nothing else moved", () => {
    const ready = run(loading("rec-1").state, succeeded(1, "rec-1")).state;
    const hovered = run(ready, {
      type: "hover_candidate",
      candidateId: "geonames:3",
    }).state;
    expect(run(hovered, selected("rec-1")).state.hoveredCandidateId).toBe(
      "geonames:3",
    );
  });

  it("names the record on screen even when the pane has no label for it", () => {
    const { state } = run(pinned, selected("rec-9", { label: "   " }));
    expect(formatPinnedToolStatusLine(state)).toBe(
      "Searching Look up place in GeoNames for rec-9…",
    );
  });
});

describe("formatPinnedToolStatusLine", () => {
  it("names the tool and the record in every phase that has one", () => {
    const ready = run(loading("rec-1").state, succeeded(1, "rec-1")).state;
    const lines = [
      formatPinnedToolStatusLine(loading("rec-1").state),
      formatPinnedToolStatusLine(ready),
      formatPinnedToolStatusLine(
        run(loading("rec-2").state, succeeded(1, "rec-2", candidates(0))).state,
      ),
      formatPinnedToolStatusLine(
        run(
          loading("rec-3").state,
          failed(1, "rec-3", "GeoNames daily credit limit reached."),
        ).state,
      ),
      formatPinnedToolStatusLine(
        run(
          loading("rec-4").state,
          failed(1, "rec-4", "Could not reach GeoNames"),
        ).state,
      ),
    ];
    expect(lines).toEqual([
      "Searching Look up place in GeoNames for rec-1…",
      "Look up place in GeoNames found 3 candidates for rec-1",
      "No matches in Look up place in GeoNames for rec-2",
      "Look up place in GeoNames limit reached while searching for rec-3",
      "Look up place in GeoNames could not finish the search for rec-4",
    ]);
    for (const line of lines) {
      expect(line).toContain("Look up place in GeoNames");
      // Records and tools are separated by words, never by a middle dot.
      expect(line).not.toContain("·");
    }
  });

  it("falls back to a plain subject when the pane has no title and no record", () => {
    const untitled = run(
      initialPinnedLiveToolState({ toolNodeId: "n", toolTitle: "  " }),
      selected("rec-1"),
    ).state;
    expect(formatPinnedToolStatusLine(untitled)).toBe(
      "Searching the pinned tool for rec-1…",
    );
    const blank = run(
      initialPinnedLiveToolState({
        toolNodeId: "n",
        toolTitle: "Look up place in GeoNames",
      }),
      {
        type: "record_changed",
        recordKey: "  ",
        recordLabel: "  ",
        selection: geoSelection("Городище"),
        selectionSignature: "sig:blank",
      },
    ).state;
    expect(formatPinnedToolStatusLine(blank)).toBe(
      "Searching Look up place in GeoNames…",
    );
  });
});

it("pausing cancels automatic demand, follows selection silently and allows manual search", () => {
  const stopped = run(
    loading().state,
    { type: "set_paused", paused: true },
    selected("b"),
  );
  expect(stopped.effects).toEqual([{ kind: "cancel", requestId: 1 }]);
  expect(stopped.state.phase.kind).toBe("idle");
  const manual = run(stopped.state, { type: "searchNow" });
  expect(invokes(manual.effects)).toMatchObject([{ recordKey: "b" }]);
  const next = run(manual.state, selected("c"));
  expect(invokes(next.effects)).toEqual([]);
  expect(invokes(run(next.state, { type: "retry" }).effects)).toMatchObject([
    { recordKey: "c" },
  ]);
  expect(
    invokes(run(next.state, { type: "set_paused", paused: false }).effects),
  ).toMatchObject([{ recordKey: "c" }]);
});
