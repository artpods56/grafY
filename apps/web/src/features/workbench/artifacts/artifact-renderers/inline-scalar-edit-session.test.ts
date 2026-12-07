import { describe, expect, it, vi } from "vitest";

import {
  INITIAL_INLINE_SCALAR_EDIT_SESSION,
  formatForRange,
  inlineScalarTier,
  isInlineJsonArtifact,
  isInlineScalarArtifact,
  niceStep,
  parseScalarDraft,
  rangeWarning,
  readScalarPayload,
  reduceInlineScalarEditSession,
  roundToStep,
  shownScalarValue,
  type InlineScalarEditAction,
  type InlineScalarEditSession,
} from "./inline-scalar-edit-session";

const artifact = {
  artifact_id: "a1",
  artifact_type: "scalar.number",
  schema_version: 1,
};
const target = { artifact, workspaceId: "ws" };
const range = { min: 0, max: 1, step: 0.1 };

function session() {
  let state: InlineScalarEditSession = INITIAL_INLINE_SCALAR_EDIT_SESSION;
  type Effect = Parameters<
    Parameters<typeof reduceInlineScalarEditSession>[2]
  >[0];
  const exec = vi.fn<(effect: Effect) => void>();
  const send = (action: InlineScalarEditAction) => {
    state = reduceInlineScalarEditSession(state, action, exec);
    return state;
  };
  return { send, exec, state: () => state };
}

describe("inline scalar and JSON identity and formatting", () => {
  it("recognizes only the supported versioned types", () => {
    for (const artifact_type of [
      "scalar.number",
      "scalar.integer",
      "scalar.boolean",
    ]) {
      expect(isInlineScalarArtifact({ artifact_type, schema_version: 1 })).toBe(
        true,
      );
      expect(isInlineScalarArtifact({ artifact_type, schema_version: 2 })).toBe(
        false,
      );
    }
    expect(
      isInlineScalarArtifact({
        artifact_type: "scalar.text",
        schema_version: 1,
      }),
    ).toBe(false);
    expect(
      isInlineJsonArtifact({ artifact_type: "json.raw", schema_version: 1 }),
    ).toBe(true);
    expect(
      isInlineJsonArtifact({ artifact_type: "json.raw", schema_version: 2 }),
    ).toBe(false);
  });

  it("reads scalar values without coercing payload text", () => {
    expect(readScalarPayload('{"value": false}', "scalar.boolean")).toBe(false);
    expect(
      readScalarPayload('{"value": "false"}', "scalar.boolean"),
    ).toBeNull();
    expect(readScalarPayload('{"value": 2.5}', "scalar.integer")).toBeNull();
    expect(readScalarPayload('{"value": 2.5}', "scalar.number")).toBe(2.5);
    expect(readScalarPayload('{"value":', "scalar.number")).toBeNull();
  });

  it("uses the plate boundaries and snaps decimals without binary noise", () => {
    expect([59, 60, 95, 96].map(inlineScalarTier)).toEqual([
      "line",
      "compact",
      "compact",
      "full",
    ]);
    expect([0.0105, 0.019, 0.045, 0.095].map(niceStep)).toEqual([
      0.01, 0.02, 0.05, 0.1,
    ]);
    expect(roundToStep(0.30000000000000004, 0.1, 0)).toBe(0.3);
    expect(roundToStep(0.31, 0.1, 0.05)).toBe(0.35);
    expect(roundToStep(3.2, 1, 0)).toBe(3);
    expect(formatForRange({ step: 0.025, min: 0 })(0.5)).toBe("0.500");
  });

  it("validates decimal and whole-number drafts and warns about bounds", () => {
    expect(parseScalarDraft("integer", " +5 ")).toEqual({ ok: true, value: 5 });
    expect(parseScalarDraft("integer", "2.0")).toEqual({
      ok: false,
      error: "Enter a whole number.",
    });
    expect(parseScalarDraft("integer", "9007199254740993")).toEqual({
      ok: false,
      error: "Too large to store exactly.",
    });
    expect(parseScalarDraft("number", " -.5e1 ")).toEqual({
      ok: true,
      value: -5,
    });
    expect(parseScalarDraft("number", "1,5")).toEqual({
      ok: false,
      error: "Use a dot for decimals.",
    });
    for (const draft of ["", "0x10", "Infinity", "1e999"]) {
      expect(parseScalarDraft("number", draft)).toEqual({
        ok: false,
        error: "Enter a number.",
      });
    }
    expect(rangeWarning(-1, range)).toBe("Below the minimum of 0");
    expect(rangeWarning(2, range)).toBe("Above the maximum of 1");
    expect(rangeWarning(1, range)).toBeNull();
  });
});

describe("reduceInlineScalarEditSession", () => {
  it("preserves invalid draft input and saves valid values outside the slider bounds", () => {
    const { send, exec } = session();
    const commit = {
      type: "commit",
      ...target,
      numericKind: "number",
    } as const;
    send({ type: "start", artifactId: "a1", value: 0.2 });
    send({ type: "change", text: "0.20" });
    expect(send(commit).kind).toBe("idle");
    send({ type: "start", artifactId: "a1", value: 0.2 });
    send({ type: "change", text: "1,5" });
    expect(send(commit)).toMatchObject({
      kind: "editing",
      draftText: "1,5",
      error: "Use a dot for decimals.",
    });
    expect(exec).not.toHaveBeenCalled();
    send({ type: "change", text: "1.5" });
    expect(send(commit).kind).toBe("saving");
    expect(exec).toHaveBeenCalledExactlyOnceWith({
      ...target,
      payload: { value: 1.5 },
    });
  });

  it("reverts a failed toggle and retries against the same source", () => {
    const { send, exec, state } = session();
    const booleanTarget = {
      ...target,
      artifact: { ...artifact, artifact_type: "scalar.boolean" },
    };
    send({ type: "toggle", ...booleanTarget, base: false, value: true });
    expect(shownScalarValue(state(), "a1", false)).toBe(true);
    const effect = exec.mock.calls[0]![0];
    send({ type: "save_failed", effect, message: "Offline" });
    expect(shownScalarValue(state(), "a1", false)).toBe(false);
    expect(state()).toMatchObject({ kind: "failed", error: "Offline" });
    send({ type: "retry" });
    expect(exec.mock.calls).toEqual([[effect], [effect]]);
  });

  it("emits one write per committed drag and chains the latest queued value", () => {
    const { send, exec, state } = session();
    const scrub = (value: number) =>
      send({ type: "scrub", artifactId: "a1", base: 0.2, value });
    const commit = (value: number) =>
      send({ type: "scrub_end", ...target, range, value });
    scrub(0.2);
    expect(commit(0.2).kind).toBe("idle");
    scrub(0.25);
    scrub(0.30000000000000004);
    expect(exec).not.toHaveBeenCalled();
    commit(0.30000000000000004);
    expect(exec).toHaveBeenCalledExactlyOnceWith({
      ...target,
      payload: { value: 0.3 },
    });
    scrub(0.6);
    commit(0.6);
    scrub(0.9);
    commit(0.9);
    expect(exec).toHaveBeenCalledTimes(1);

    const nextRef = { ...artifact, artifact_id: "a2", content_hash: "hash" };
    send({ type: "saved", effect: exec.mock.calls[0]![0], nextRef });
    expect(exec).toHaveBeenNthCalledWith(2, {
      workspaceId: "ws",
      artifact: nextRef,
      payload: { value: 0.9 },
    });
    send({
      type: "saved",
      effect: exec.mock.calls[1]![0],
      nextRef: { ...artifact, artifact_id: "a3" },
    });
    expect(shownScalarValue(state(), "a3", null)).toBe(0.9);
    expect(send({ type: "synced", artifactId: "a3" })).toEqual(
      INITIAL_INLINE_SCALAR_EDIT_SESSION,
    );
  });

  it("keeps a second drag in progress after the first save returns", () => {
    const { send, exec } = session();
    send({ type: "scrub", artifactId: "a1", base: 0.2, value: 0.3 });
    send({ type: "scrub_end", ...target, range, value: 0.3 });
    send({ type: "scrub", artifactId: "a1", base: 0.3, value: 0.5 });
    const nextRef = { ...artifact, artifact_id: "a2" };
    expect(
      send({ type: "saved", effect: exec.mock.calls[0]![0], nextRef }),
    ).toEqual({
      kind: "scrubbing",
      artifactId: "a2",
      base: 0.3,
      draftValue: 0.5,
    });
    send({
      type: "scrub_end",
      ...target,
      artifact: nextRef,
      range,
      value: 0.5,
    });
    expect(exec).toHaveBeenNthCalledWith(2, {
      workspaceId: "ws",
      artifact: nextRef,
      payload: { value: 0.5 },
    });
  });
});
