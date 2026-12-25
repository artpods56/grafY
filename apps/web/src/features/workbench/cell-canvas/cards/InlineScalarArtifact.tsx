"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR from "swr";

import { Field, TextInput } from "@/components/ui/field";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import { isFeedbackFrozen } from "@/features/feedback/use-feedback-freeze";
import { createArtifact, createdArtifactToRef } from "@/lib/api/artifacts";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";
import {
  cardTextKey,
  cardTextLimit,
  fetchCardText,
} from "../../artifacts/artifact-renderers/card-text";
import {
  INITIAL_INLINE_SCALAR_EDIT_SESSION,
  defaultRangeDraft,
  formatForRange,
  inlineScalarTier,
  parseScalarDraft,
  rangeWarning,
  readLocalRange,
  readScalarPayload,
  reduceInlineScalarEditSession,
  roundToStep,
  shownScalarValue,
  type NumericKind,
  type RangeDraft,
} from "../../artifacts/artifact-renderers/inline-scalar-edit-session";
import { useReportDraft } from "../../config-ui/CommitOnBlur";
import type { NumericRange } from "../cell-contracts";
import { stopCardDrag } from "./CellOperatorCard";
import { InlineEditFooter } from "./InlineEditFooter";
import type { InlineArtifactProps } from "./inline-artifact-editing";

const MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, monospace";

const x = stylex.create({
  root: {
    boxSizing: "border-box",
    height: "100%",
    paddingBlock: "6px",
    paddingInline: "10px",
    display: "flex",
    flexDirection: "column",
    justifyContent: "safe center",
    gap: "4px",
    overflowY: "auto",
  },
  boolean: {
    opacity: "var(--cell-micro-text-opacity, 1)",
    display: "flex",
    alignItems: "center",
    gap: "7px",
    fontFamily: MONO_FONT,
    fontSize: "12px",
    color: tokens.colorText,
  },
  muted: { color: tokens.colorMuted },
  numeral: (fontSize: number) => ({
    display: "block",
    width: "100%",
    fontFamily: MONO_FONT,
    fontVariantNumeric: "tabular-nums",
    fontSize,
    lineHeight: 1.15,
    color: tokens.colorText,
  }),
  staticNumeral: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  input: {
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: 0,
    flexShrink: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    outline: "none",
    backgroundColor: "transparent",
    cursor: "text",
    boxShadow: {
      default: "none",
      ":focus": `inset 0 -1px 0 ${tokens.colorAccentBorder}`,
    },
  },
  invalid: {
    boxShadow: `inset 0 -1px 0 ${tokens.colorDanger}`,
  },
  ticks: {
    opacity: "var(--cell-micro-text-opacity, 1)",
    display: "flex",
    justifyContent: "space-between",
    fontFamily: MONO_FONT,
    fontSize: "9px",
    color: tokens.colorMuted,
  },
  fields: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    alignItems: "end",
    gap: "4px",
  },
  srOnly: {
    position: "absolute",
    width: "1px",
    height: "1px",
    padding: 0,
    overflow: "hidden",
    clipPath: "inset(50%)",
    whiteSpace: "nowrap",
  },
});

const RANGE_FIELDS = [
  { key: "min", label: "Min" },
  { key: "max", label: "Max" },
  { key: "step", label: "Step" },
] as const;

export function InlineScalarArtifact({
  cardTitle,
  workspaceId,
  artifact,
  plateHeight,
  selected,
  canEditInline,
  editing = false,
  punched = false,
  numericRange,
  focused = false,
  producerLinked = false,
  onEditingChange,
  onSaveArtifact,
}: InlineArtifactProps & {
  numericRange: NumericRange | null;
  focused?: boolean;
  producerLinked?: boolean;
}) {
  const { data } = useSWR(
    cardTextKey(workspaceId, artifact.artifact_id, cardTextLimit(artifact)),
    fetchCardText,
    { revalidateIfStale: false },
  );
  const loaded = React.useMemo(
    () =>
      data && !data.truncated
        ? readScalarPayload(data.text, artifact.artifact_type)
        : null,
    [data, artifact.artifact_type],
  );
  const [session, dispatch] = useEffectReducer(
    reduceInlineScalarEditSession,
    INITIAL_INLINE_SCALAR_EDIT_SESSION,
    (effect, send) => {
      void createArtifact(effect.workspaceId, {
        artifact_type: effect.artifact.artifact_type,
        schema_version: effect.artifact.schema_version,
        payload: effect.payload,
        derived_from_artifact_id: effect.artifact.artifact_id,
      }).then(
        (created) => {
          const nextRef = createdArtifactToRef(created);
          send({ type: "saved", effect, nextRef });
          onSaveArtifact?.(nextRef);
        },
        (failure: unknown) =>
          send({
            type: "save_failed",
            effect,
            message:
              failure instanceof Error
                ? failure.message
                : "Could not save value.",
          }),
      );
    },
  );
  React.useEffect(() => {
    if (loaded !== null)
      dispatch({ type: "synced", artifactId: artifact.artifact_id });
  }, [artifact.artifact_id, loaded, dispatch]);

  const rootRef = React.useRef<HTMLDivElement>(null);
  const inputRef = React.useRef<HTMLInputElement>(null);
  const skipNextBlur = React.useRef(false);
  const nameId = React.useId();
  const rangeId = React.useId();
  const [rangeDraft, setRangeDraft] = React.useState<RangeDraft | null>(null);
  const [rangeOpen, setRangeOpen] = React.useState(false);

  const shown = shownScalarValue(session, artifact.artifact_id, loaded);
  const hasValue = shown !== null;
  React.useEffect(() => {
    if (!editing) return;
    if (!canEditInline) {
      onEditingChange?.(false);
      return;
    }
    if (!hasValue) return;
    const input = inputRef.current;
    if (input) {
      input.focus({ preventScroll: true });
      input.select();
    } else {
      rootRef.current
        ?.querySelector<HTMLElement>('[role="switch"]')
        ?.focus({ preventScroll: true });
    }
  }, [canEditInline, editing, hasValue, onEditingChange]);

  const active =
    canEditInline && (selected || editing || session.kind !== "idle");
  const stop = (event: React.SyntheticEvent) => event.stopPropagation();
  const isolation = canEditInline
    ? {
        onPointerDown: active ? stopCardDrag : undefined,
        onDoubleClick: stop,
        onCopy: stop,
        onCut: stop,
        onPaste: stop,
        onKeyDown: (event: React.KeyboardEvent) => {
          if (event.key !== "Tab") stop(event);
        },
      }
    : undefined;
  const saving = session.kind === "saving";
  const failed = session.kind === "failed";
  const [typing, setTyping] = React.useState(false);
  // A removed input reports no blur.
  if (typing && !active) setTyping(false);
  // Saving the Project while the value is only here would pause editing.
  useReportDraft(
    typing ||
      saving ||
      (session.kind !== "idle" && session.artifactId === artifact.artifact_id),
  );
  const error = session.kind === "editing" || failed ? session.error : null;
  const retry = { label: "Retry", onClick: () => dispatch({ type: "retry" }) };
  const title = producerLinked ? "Set by the node that produced it" : undefined;
  const status = error ?? (saving ? "Saving…" : null);
  const target = { workspaceId, artifact };

  if (shown === null) return null;
  if (typeof shown === "boolean") {
    const readout = (
      <span title={title} {...stylex.props(x.boolean, !shown && x.muted)}>
        {String(shown)}
      </span>
    );
    if (!canEditInline) return readout;
    return (
      <div ref={rootRef} {...stylex.props(x.root)} {...isolation}>
        <div {...stylex.props(x.boolean)}>
          <span id={nameId} {...stylex.props(x.srOnly)}>
            {cardTitle}
          </span>
          <Switch
            checked={shown}
            aria-labelledby={nameId}
            size="dense"
            className="nodrag nopan"
            onCheckedChange={(value) =>
              dispatch({ type: "toggle", ...target, base: shown, value })
            }
          />
          {readout}
        </div>
        {status ? (
          <InlineEditFooter
            status={status}
            tone={error ? "danger" : "muted"}
            actions={failed ? [retry] : []}
            gripClear={!punched}
          />
        ) : null}
      </div>
    );
  }

  const kind: NumericKind =
    artifact.artifact_type === "scalar.integer" ? "integer" : "number";
  const tier = focused ? "full" : inlineScalarTier(plateHeight);
  const localRange = rangeDraft ? readLocalRange(rangeDraft, kind) : null;
  const range: NumericRange | null =
    numericRange ??
    (localRange ? { ...localRange, label: cardTitle, source: "local" } : null);
  const format = range ? formatForRange(range) : String;
  const editDraft =
    session.kind === "editing" && session.artifactId === artifact.artifact_id;
  const draftText = editDraft
    ? session.draftText
    : String(failed ? session.value : shown);
  const parsed = parseScalarDraft(kind, draftText);
  const warning =
    canEditInline && parsed.ok ? rangeWarning(parsed.value, range) : null;
  const showRangeButton =
    selected && canEditInline && tier === "full" && !numericRange;
  const showRangeFields = showRangeButton && rangeOpen && rangeDraft !== null;
  const rangeError =
    showRangeFields && !localRange
      ? "Enter a minimum below the maximum and a positive step."
      : null;
  const footerStatus = status ?? rangeError ?? warning;
  const footerActions = [
    ...(failed ? [retry] : []),
    ...(showRangeButton
      ? [
          {
            label: "Range",
            variant: "quiet" as const,
            expanded: showRangeFields,
            controls: rangeId,
            onClick: () => {
              if (!rangeDraft) setRangeDraft(defaultRangeDraft(shown, kind));
              setRangeOpen(!showRangeFields);
            },
          },
        ]
      : []),
    ...(showRangeFields
      ? [
          {
            label: "Clear",
            onClick: () => {
              setRangeDraft(null);
              setRangeOpen(false);
            },
          },
        ]
      : []),
  ];
  const showFooter =
    tier !== "line" && (footerStatus || footerActions.length > 0);
  const showSlider =
    canEditInline &&
    range &&
    !showRangeFields &&
    (tier === "full" || (tier === "compact" && !showFooter));
  const fontSize = Math.round(
    Math.min(focused ? 56 : 28, Math.max(13, plateHeight * 0.24)),
  );
  const inputStyle = stylex.props(
    x.numeral(fontSize),
    x.input,
    tier === "line" && !!error && x.invalid,
    zoomInk.headline,
  );
  const commit = () =>
    dispatch({ type: "commit", ...target, numericKind: kind });
  const start = () =>
    dispatch({ type: "start", artifactId: artifact.artifact_id, value: shown });

  return (
    <div
      ref={rootRef}
      data-inline-scalar-tier={tier}
      {...stylex.props(x.root)}
      {...isolation}
    >
      {active ? (
        <input
          ref={inputRef}
          {...inputStyle}
          className={`nodrag nopan ${inputStyle.className ?? ""}`}
          type="text"
          inputMode={kind === "integer" ? "numeric" : "decimal"}
          spellCheck={false}
          autoComplete="off"
          aria-label={`Edit ${cardTitle}`}
          aria-invalid={!!error}
          title={(tier === "line" ? footerStatus : null) ?? undefined}
          value={draftText}
          readOnly={saving || session.kind === "scrubbing"}
          onFocus={() => {
            setTyping(true);
            start();
          }}
          onChange={(event) => {
            start();
            dispatch({ type: "change", text: event.target.value });
          }}
          onBlur={() => {
            setTyping(false);
            // The feedback picker's focus grab is not a person leaving the
            // editor: keep the draft uncommitted so it can be the target.
            if (isFeedbackFrozen()) return;
            if (skipNextBlur.current) skipNextBlur.current = false;
            else commit();
          }}
          onKeyDown={(event) => {
            if (isComposingKeyEvent(event.nativeEvent)) return;
            if (event.key === "Escape") {
              event.preventDefault();
              skipNextBlur.current = true;
              dispatch({ type: "cancel" });
              event.currentTarget.blur();
              onEditingChange?.(false);
            } else if (event.key === "Enter") {
              event.preventDefault();
              if (failed) dispatch({ type: "retry" });
              else commit();
            } else if (
              range &&
              (event.key === "ArrowUp" || event.key === "ArrowDown")
            ) {
              event.preventDefault();
              if (event.currentTarget.readOnly) return;
              start();
              const direction = event.key === "ArrowUp" ? 1 : -1;
              const next =
                (parsed.ok ? parsed.value : shown) +
                direction * range.step * (event.shiftKey ? 10 : 1);
              dispatch({
                type: "change",
                text: String(roundToStep(next, range.step, range.min)),
              });
            }
          }}
        />
      ) : (
        <span
          title={title}
          {...stylex.props(
            x.numeral(fontSize),
            x.staticNumeral,
            zoomInk.headline,
          )}
        >
          {String(shown)}
        </span>
      )}
      {showSlider ? (
        <div onPointerDownCapture={() => inputRef.current?.blur()}>
          <Slider
            size="dense"
            showValue={false}
            className="nodrag nopan"
            label={range.label}
            min={range.min}
            max={range.max}
            step={range.step}
            value={Math.max(range.min, Math.min(range.max, shown))}
            onValueChange={(value) =>
              dispatch({
                type: "scrub",
                artifactId: artifact.artifact_id,
                base: shown,
                value,
              })
            }
            onValueCommitted={(value) =>
              dispatch({ type: "scrub_end", ...target, range, value })
            }
          />
          {tier === "full" ? (
            <div {...stylex.props(x.ticks)}>
              <span>{format(range.min)}</span>
              <span>{format(range.max)}</span>
            </div>
          ) : null}
        </div>
      ) : null}
      {showRangeFields ? (
        <div id={rangeId} {...stylex.props(x.fields)}>
          {RANGE_FIELDS.map(({ key, label }) => (
            <Field key={key} size="dense" label={label}>
              <TextInput
                size="dense"
                inputMode={kind === "integer" ? "numeric" : "decimal"}
                value={rangeDraft[key]}
                onChange={(event) =>
                  setRangeDraft({ ...rangeDraft, [key]: event.target.value })
                }
              />
            </Field>
          ))}
        </div>
      ) : null}
      {showFooter ? (
        <InlineEditFooter
          status={footerStatus}
          tone={
            error || rangeError
              ? "danger"
              : warning && !status
                ? "warning"
                : "muted"
          }
          actions={footerActions}
          gripClear={!punched}
        />
      ) : null}
      {tier === "line" && error ? (
        <span role="alert" {...stylex.props(x.srOnly)}>
          {error}
        </span>
      ) : null}
    </div>
  );
}
