import type { ArtifactRef } from "@/lib/api";

import type { InlineTextSaveEffect } from "./inline-text-edit-session";

type ArtifactType = Pick<ArtifactRef, "artifact_type" | "schema_version">;
type Scalar = boolean | number;
export type NumericKind = "integer" | "number";
type Step = { readonly step: number; readonly min: number };
type Bounds = { readonly min: number; readonly max: number };

export function isInlineScalarArtifact(ref: ArtifactType): boolean {
  return (
    ref.schema_version === 1 &&
    (ref.artifact_type === "scalar.boolean" ||
      ref.artifact_type === "scalar.integer" ||
      ref.artifact_type === "scalar.number")
  );
}

export function isInlineJsonArtifact(ref: ArtifactType): boolean {
  return ref.schema_version === 1 && ref.artifact_type === "json.raw";
}

export const INLINE_SCALAR_FULL_PLATE = 96;
export const INLINE_SCALAR_LINE_PLATE = 60;

export function inlineScalarTier(height: number): "full" | "compact" | "line" {
  if (height >= INLINE_SCALAR_FULL_PLATE) return "full";
  return height >= INLINE_SCALAR_LINE_PLATE ? "compact" : "line";
}

export function readScalarPayload(text: string, type: string): Scalar | null {
  try {
    const payload: unknown = JSON.parse(text);
    if (!payload || typeof payload !== "object" || !("value" in payload))
      return null;
    const value = payload.value;
    if (type === "scalar.boolean")
      return typeof value === "boolean" ? value : null;
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    return type === "scalar.integer" && !Number.isInteger(value) ? null : value;
  } catch {
    return null;
  }
}

export function niceStep(raw: number): number {
  if (!Number.isFinite(raw) || raw <= 0) return 1;
  const exponent = Math.floor(Math.log10(raw));
  // Number can't represent 1e-324, though 5e-324 is still a valid step.
  const unit = Number(`1e${exponent}`);
  if (unit === 0) return Number.MIN_VALUE;
  const magnitude = raw / unit;
  const multiple =
    magnitude < 1.5 ? 1 : magnitude < 3.5 ? 2 : magnitude < 7.5 ? 5 : 10;
  const step = Number(`${multiple}e${exponent}`);
  return Number.isFinite(step) ? step : unit;
}

function decimalPlaces(value: number): number {
  const [mantissa = "", exponent = "0"] = String(value).split("e");
  return Math.max(0, (mantissa.split(".")[1]?.length ?? 0) - Number(exponent));
}

function rangeDigits(step: number, min: number): number {
  return Math.max(decimalPlaces(step), decimalPlaces(min));
}

export function roundToStep(value: number, step: number, min: number): number {
  const rounded = min + Math.round((value - min) / step) * step;
  if (!Number.isFinite(rounded)) return value;
  const digits = rangeDigits(step, min);
  return digits <= 100
    ? Number(rounded.toFixed(digits))
    : Number(rounded.toPrecision(15));
}

export function formatForRange({ step, min }: Step): (value: number) => string {
  const digits = rangeDigits(step, min);
  return (value) => {
    const places = Math.max(digits, decimalPlaces(value));
    return places <= 100 ? value.toFixed(places) : String(value);
  };
}

export function parseScalarDraft(
  kind: NumericKind,
  text: string,
): { ok: true; value: number } | { ok: false; error: string } {
  const draft = text.trim();
  const value = Number(draft);
  if (kind === "integer") {
    if (!/^[+-]?\d+$/.test(draft))
      return { ok: false, error: "Enter a whole number." };
    if (!Number.isSafeInteger(value))
      return { ok: false, error: "Too large to store exactly." };
    return { ok: true, value };
  }
  if (/^[+-]?\d+,\d+$/.test(draft))
    return { ok: false, error: "Use a dot for decimals." };
  if (
    !/^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/.test(draft) ||
    !Number.isFinite(value)
  ) {
    return { ok: false, error: "Enter a number." };
  }
  return { ok: true, value };
}

export function rangeWarning(
  value: number,
  range: Bounds | null,
): string | null {
  if (!range) return null;
  if (value < range.min) return `Below the minimum of ${range.min}`;
  if (value > range.max) return `Above the maximum of ${range.max}`;
  return null;
}

export type RangeDraft = Record<"min" | "max" | "step", string>;

export function defaultRangeDraft(
  value: number,
  kind: NumericKind,
): RangeDraft {
  const magnitude = Math.abs(value);
  const max =
    kind === "integer"
      ? Math.min(
          Number.MAX_SAFE_INTEGER,
          Math.max(10, Math.ceil(magnitude * 2)),
        )
      : magnitude <= 1
        ? 1
        : Math.min(Number.MAX_VALUE, 10 ** Math.ceil(Math.log10(magnitude)));
  return {
    min: "0",
    max: String(max),
    step: String(kind === "integer" ? 1 : niceStep(max / 100)),
  };
}

export function readLocalRange(
  draft: RangeDraft,
  kind: NumericKind,
): (Bounds & Step) | null {
  const min = parseScalarDraft(kind, draft.min);
  const max = parseScalarDraft(kind, draft.max);
  const step = parseScalarDraft(kind, draft.step);
  if (
    !min.ok ||
    !max.ok ||
    !step.ok ||
    min.value >= max.value ||
    step.value <= 0
  )
    return null;
  return {
    min: min.value,
    max: max.value,
    step: step.value,
  };
}

type SaveTarget = Pick<InlineTextSaveEffect, "workspaceId" | "artifact">;
type InlineScalarSaveEffect = SaveTarget & {
  readonly payload: { readonly value: Scalar };
};
type Snapshot = { readonly artifactId: string; readonly value: Scalar };

export type InlineScalarEditSession =
  | { readonly kind: "idle"; readonly lastSaved: Snapshot | null }
  | {
      readonly kind: "editing";
      readonly artifactId: string;
      readonly base: number;
      readonly draftText: string;
      readonly error: string | null;
    }
  | {
      readonly kind: "scrubbing";
      readonly artifactId: string;
      readonly base: number;
      readonly draftValue: number;
    }
  | {
      readonly kind: "saving";
      readonly artifactId: string;
      readonly base: Scalar;
      readonly value: Scalar;
      readonly effect: InlineScalarSaveEffect;
      readonly queued: Scalar | null;
      readonly draftValue: number | null;
    }
  | {
      readonly kind: "failed";
      readonly artifactId: string;
      readonly base: Scalar;
      readonly value: Scalar;
      readonly effect: InlineScalarSaveEffect;
      readonly error: string;
    };

export type InlineScalarEditAction =
  | {
      readonly type: "start";
      readonly artifactId: string;
      readonly value: number;
    }
  | { readonly type: "change"; readonly text: string }
  | ({
      readonly type: "commit";
      readonly numericKind: NumericKind;
    } & SaveTarget)
  | { readonly type: "cancel" }
  | ({
      readonly type: "toggle";
      readonly base: boolean;
      readonly value: boolean;
    } & SaveTarget)
  | {
      readonly type: "scrub";
      readonly artifactId: string;
      readonly base: number;
      readonly value: number;
    }
  | ({
      readonly type: "scrub_end";
      readonly value: number;
      readonly range: Bounds & Step;
    } & SaveTarget)
  | {
      readonly type: "saved";
      readonly effect: InlineScalarSaveEffect;
      readonly nextRef: ArtifactRef;
    }
  | {
      readonly type: "save_failed";
      readonly effect: InlineScalarSaveEffect;
      readonly message: string;
    }
  | { readonly type: "synced"; readonly artifactId: string }
  | { readonly type: "retry" };

export const INITIAL_INLINE_SCALAR_EDIT_SESSION: InlineScalarEditSession = {
  kind: "idle",
  lastSaved: null,
};

function idle(artifactId: string, value: Scalar): InlineScalarEditSession {
  return { kind: "idle", lastSaved: { artifactId, value } };
}

export function shownScalarValue(
  state: InlineScalarEditSession,
  artifactId: string,
  loaded: Scalar | null,
): Scalar | null {
  if (state.kind === "idle") {
    return state.lastSaved?.artifactId === artifactId
      ? state.lastSaved.value
      : loaded;
  }
  if (state.kind === "saving")
    return state.draftValue ?? state.queued ?? state.value;
  if (state.artifactId !== artifactId) return loaded;
  return state.kind === "scrubbing" ? state.draftValue : state.base;
}

export function reduceInlineScalarEditSession(
  state: InlineScalarEditSession,
  action: InlineScalarEditAction,
  exec: (effect: InlineScalarSaveEffect) => void,
): InlineScalarEditSession {
  const save = (
    target: SaveTarget,
    base: Scalar,
    value: Scalar,
    draftValue: number | null = null,
  ): InlineScalarEditSession => {
    const effect = {
      workspaceId: target.workspaceId,
      artifact: target.artifact,
      payload: { value },
    };
    exec(effect);
    return {
      kind: "saving",
      artifactId: target.artifact.artifact_id,
      base,
      value,
      effect,
      queued: null,
      draftValue,
    };
  };

  switch (action.type) {
    case "start":
      if (
        state.kind === "saving" ||
        state.kind === "scrubbing" ||
        (state.kind === "editing" && state.artifactId === action.artifactId)
      )
        return state;
      return {
        kind: "editing",
        artifactId: action.artifactId,
        base: action.value,
        draftText: String(
          state.kind === "failed" && state.artifactId === action.artifactId
            ? state.value
            : action.value,
        ),
        error:
          state.kind === "failed" && state.artifactId === action.artifactId
            ? state.error
            : null,
      };
    case "change":
      return state.kind === "editing"
        ? { ...state, draftText: action.text, error: null }
        : state;
    case "commit": {
      if (
        state.kind !== "editing" ||
        state.artifactId !== action.artifact.artifact_id
      )
        return state;
      const parsed = parseScalarDraft(action.numericKind, state.draftText);
      if (!parsed.ok) return { ...state, error: parsed.error };
      return parsed.value === state.base
        ? idle(state.artifactId, state.base)
        : save(action, state.base, parsed.value);
    }
    case "cancel":
      if (state.kind === "saving") return state;
      return state.kind === "idle" ? state : idle(state.artifactId, state.base);
    case "toggle":
      if (state.kind === "saving") return { ...state, queued: action.value };
      return action.value === action.base
        ? state
        : save(action, action.base, action.value);
    case "scrub":
      if (state.kind === "saving")
        return { ...state, draftValue: action.value };
      return {
        kind: "scrubbing",
        artifactId: action.artifactId,
        base: state.kind === "scrubbing" ? state.base : action.base,
        draftValue: action.value,
      };
    case "scrub_end": {
      const { min, max, step } = action.range;
      const value = Math.max(
        min,
        Math.min(max, roundToStep(action.value, step, min)),
      );
      if (state.kind === "saving")
        return { ...state, queued: value, draftValue: null };
      if (
        state.kind !== "scrubbing" ||
        state.artifactId !== action.artifact.artifact_id
      )
        return state;
      return value === state.base
        ? idle(state.artifactId, state.base)
        : save(action, state.base, value);
    }
    case "saved": {
      if (state.kind !== "saving" || action.effect !== state.effect)
        return state;
      const artifactId = action.nextRef.artifact_id;
      if (state.queued !== null && state.queued !== state.value) {
        return save(
          { workspaceId: state.effect.workspaceId, artifact: action.nextRef },
          state.value,
          state.queued,
          state.draftValue,
        );
      }
      if (state.draftValue !== null && typeof state.value === "number") {
        return {
          kind: "scrubbing",
          artifactId,
          base: state.value,
          draftValue: state.draftValue,
        };
      }
      return idle(artifactId, state.value);
    }
    case "save_failed":
      if (state.kind !== "saving" || action.effect !== state.effect)
        return state;
      return {
        kind: "failed",
        artifactId: state.artifactId,
        base: state.base,
        value: state.queued ?? state.value,
        effect: state.effect,
        error: action.message,
      };
    case "synced":
      if (state.kind === "idle") {
        return state.lastSaved?.artifactId === action.artifactId
          ? INITIAL_INLINE_SCALAR_EDIT_SESSION
          : state;
      }
      return state.kind !== "saving" && state.artifactId !== action.artifactId
        ? INITIAL_INLINE_SCALAR_EDIT_SESSION
        : state;
    case "retry":
      if (state.kind !== "failed") return state;
      return state.value === state.base
        ? idle(state.artifactId, state.base)
        : save(state.effect, state.base, state.value);
  }
}
