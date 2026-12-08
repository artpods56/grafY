"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { phoneTouch } from "@/components/ui/touch-target";
import type { ArtifactRef } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { frameDialogStyles as frame } from "./dialogs.styles";
import {
  initialUseInStepState,
  inStepReducer,
  inStepView,
  type UseInStepContext,
  type UseInStepHow,
  type UseInStepNow,
  type UseInStepTarget,
} from "./use-in-step-reducer";

const s = stylex.create({
  choices: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  legend: {
    padding: 0,
    marginBottom: tokens.space2,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorText,
  },
  choice: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
    cursor: "pointer",
  },
  radio: { margin: 0 },
  note: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  warning: { color: tokens.colorWarning },
});

export interface UseInStepRequest {
  readonly refs: readonly ArtifactRef[];
  /** The card on the open Graph the files came from, if any. */
  readonly sourceCardId: string | null;
}

export interface UseInStepChoice {
  readonly refs: readonly ArtifactRef[];
  /** How many of the chosen files are new to the input. */
  readonly added: number;
  readonly target: UseInStepTarget;
  readonly how: UseInStepHow;
  readonly sourceCardId: string | null;
}

export interface UseInStepDialogProps {
  readonly request: UseInStepRequest | null;
  /** The open Graph's steps and the catalog, without the files. */
  readonly context: Omit<UseInStepContext, "refs">;
  readonly onUse: (choice: UseInStepChoice) => void;
  readonly onClose: () => void;
}

/** "Use {n} files in a step" (§9.4): which step, how it reads them, replace or add. */
export function UseInStepDialog({
  request,
  context,
  onUse,
  onClose,
}: UseInStepDialogProps) {
  const count = request?.refs.length ?? 0;
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>{t("useIn.title", { count })}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {request ? (
            <UseInStepForm
              ctx={{ ...context, refs: request.refs }}
              sourceCardId={request.sourceCardId}
              onCancel={onClose}
              onUse={(choice) => {
                onClose();
                onUse(choice);
              }}
            />
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function nowLabel(now: UseInStepNow): string {
  return now.kind === "files"
    ? t("files.count", { count: now.refs.length })
    : t("useIn.nowStep", { step: now.title });
}

function targetLabel(target: UseInStepTarget): string {
  const base = `${target.stepTitle} › ${target.portTitle}`;
  return target.now
    ? `${base} · ${t("useIn.now", { what: nowLabel(target.now) })}`
    : base;
}

function UseInStepForm({
  ctx,
  sourceCardId,
  onCancel,
  onUse,
}: {
  readonly ctx: UseInStepContext;
  readonly sourceCardId: string | null;
  readonly onCancel: () => void;
  readonly onUse: (choice: UseInStepChoice) => void;
}) {
  const [state, dispatch] = React.useReducer(
    inStepReducer,
    ctx,
    initialUseInStepState,
  );
  const view = inStepView(ctx, state);
  const { target } = view;

  if (view.problem === "mixed" || view.problem === "noInput") {
    return (
      <div {...stylex.props(frame.form)}>
        <p {...stylex.props(frame.message)}>
          {t(view.problem === "mixed" ? "useIn.mixed" : "useIn.noInput")}
        </p>
        <div {...stylex.props(frame.actions)}>
          <Button
            type="button"
            variant="secondary"
            xstyle={phoneTouch.on}
            onClick={onCancel}
          >
            {t("useIn.cancel")}
          </Button>
        </div>
      </div>
    );
  }

  const count = view.refs.length;
  return (
    <form
      {...stylex.props(frame.form)}
      data-use-in-step-dialog=""
      onSubmit={(event) => {
        event.preventDefault();
        if (!target || !view.canUse) return;
        onUse({
          refs: view.refs,
          added: ctx.refs.length - view.skipped,
          target,
          how: view.how,
          sourceCardId,
        });
      }}
    >
      <Field label={t("useIn.which")}>
        <Select
          block
          xstyle={phoneTouch.on}
          value={state.targetKey ?? ""}
          options={[
            // The two sections the option list was grouped into; the closed list
            // is flat, so each heading travels as a row nobody can pick.
            ...(view.targets.length > 0
              ? [
                  {
                    value: "group:on-graph",
                    label: t("useIn.onGraph"),
                    disabled: true,
                  },
                  ...view.targets.map((entry) => ({
                    value: entry.key,
                    label: targetLabel(entry),
                  })),
                ]
              : []),
            ...(view.newSteps.length > 0
              ? [
                  {
                    value: "group:new-step",
                    label: t("useIn.newStep"),
                    disabled: true,
                  },
                  ...view.newSteps.map((entry) => ({
                    value: entry.key,
                    label: targetLabel(entry),
                  })),
                ]
              : []),
          ]}
          onValueChange={(key) => dispatch({ type: "target", key })}
        />
      </Field>

      {target ? (
        <p {...stylex.props(frame.message)} data-use-in-step-mode={target.mode}>
          {t(target.mode === "map" ? "useIn.map" : "useIn.direct", {
            step: target.stepTitle,
            count,
          })}
        </p>
      ) : null}

      {target?.now && view.canAppend ? (
        <fieldset {...stylex.props(s.choices)}>
          <legend {...stylex.props(s.legend)}>{t("useIn.how")}</legend>
          {(["replace", "append"] as const).map((how) => (
            <label key={how} {...stylex.props(s.choice, phoneTouch.on)}>
              <input
                type="radio"
                name="use-in-step-how"
                value={how}
                checked={view.how === how}
                onChange={() => dispatch({ type: "how", how })}
                {...stylex.props(s.radio)}
              />
              {how === "replace"
                ? t("useIn.replace", {
                    what: target.now ? nowLabel(target.now) : "",
                  })
                : t("useIn.append")}
            </label>
          ))}
          {view.how === "append" && view.skipped > 0 ? (
            <p {...stylex.props(s.note)}>
              {t("useIn.duplicates", { count: view.skipped })}
            </p>
          ) : null}
        </fieldset>
      ) : target?.now ? (
        <p {...stylex.props(s.note)}>
          {t("useIn.replace", { what: nowLabel(target.now) })}
        </p>
      ) : null}

      {view.tooMany ? (
        <p role="alert" {...stylex.props(s.note, s.warning)}>
          {t("useIn.tooMany")}
        </p>
      ) : null}

      <div {...stylex.props(frame.actions)}>
        <Button
          type="button"
          variant="secondary"
          xstyle={phoneTouch.on}
          onClick={onCancel}
        >
          {t("useIn.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          xstyle={phoneTouch.on}
          disabled={!view.canUse || !target}
        >
          {t("useIn.use", { count: ctx.refs.length })}
        </Button>
      </div>
    </form>
  );
}
