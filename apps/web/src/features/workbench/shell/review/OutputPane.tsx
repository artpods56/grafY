"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Pencil } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { PaneShell } from "../../artifacts/presentation/PaneShell";
import { ReviewEditor } from "./ReviewEditor";
import { PaneMessage, ReviewArtifactView } from "./ReviewArtifactView";
import type { ReviewView } from "./review-view";
import { paneStyles } from "./SourcePane";

const s = stylex.create({
  reason: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
});

/**
 * The output's entry on screen (§8.2 Output pane): its reading at reading
 * size, a table or a picture, under "Original reading" or "✎ Corrected by
 * {name} · {when}", with Edit for an authorable type that has an editor.
 * In the editing phases it holds the inline editor. Under Failed it says why
 * the page failed.
 */
export function OutputPane({
  view,
  windowControls,
  onHeaderDragStart,
}: {
  view: ReviewView;
  /** Stage split, maximize and close, drawn with this pane's own actions. */
  windowControls?: React.ReactNode;
  /** A press on the header that may drag this pane elsewhere in the Stage. */
  onHeaderDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
}) {
  const entry = view.entryAt(view.state.index);
  const phase = view.state.phase;
  const correction = entry.correction ?? null;
  // On screen: the correction when there is one, else the step's reading.
  const shown = correction?.ref ?? entry.output;
  const editingPhase =
    phase.kind === "editing" ||
    phase.kind === "saving" ||
    phase.kind === "confirmStep" ||
    phase.kind === "conflict";
  const editing = view.editing;

  let body: React.ReactNode;
  if (entry.failure) {
    body = (
      <PaneMessage>
        {entry.failure.reason
          ? t("review.failedReason", { reason: entry.failure.reason })
          : t("review.failedUnknown")}
      </PaneMessage>
    );
  } else if (shown && editingPhase && editing) {
    body = (
      <ReviewEditor
        workspaceId={view.workspaceId}
        artifact={editing.base ?? shown}
        saving={phase.kind === "saving"}
        error={phase.kind === "editing" ? phase.error : null}
        onDraft={editing.onDraft}
        onDirty={(dirty) => view.dispatch({ type: "draftChanged", dirty })}
        onSave={() => view.dispatch({ type: "save", hasStep: editing.hasStep })}
        onCancel={() => view.dispatch({ type: "cancelEdit" })}
      />
    );
  } else if (shown) {
    body = (
      <ReviewArtifactView
        workspaceId={view.workspaceId}
        artifact={shown}
        previewKind={view.previewKindOf(shown)}
        name={view.outputTitle}
      />
    );
  } else {
    body = <PaneMessage>{t("review.noOutput")}</PaneMessage>;
  }

  const head = t("review.outputHead", {
    output: view.outputTitle,
    state: correction
      ? t("review.correctedMark", { label: correction.label })
      : t("review.original"),
  });
  const showEdit =
    !entry.failure &&
    shown !== null &&
    !editingPhase &&
    editing !== undefined &&
    phase.kind === "reading";
  return (
    <PaneShell
      ariaLabel={view.outputTitle}
      onHeaderDragStart={onHeaderDragStart}
      markers={{
        "review-pane": "output",
        corrected: correction ? "" : undefined,
      }}
      headerLeading={
        <span {...stylex.props(paneStyles.headTitle)}>
          {view.compare?.on
            ? t("review.compare.nowHead", {
                now: view.compare.nowLabel,
                head,
              })
            : head}
        </span>
      }
      headerMeta={
        showEdit && editing.reason ? (
          <span {...stylex.props(s.reason)}>{editing.reason}</span>
        ) : undefined
      }
      headerActions={
        (showEdit && editing.available) || windowControls ? (
          <>
            {showEdit && editing.available ? (
              <Button
                variant="secondary"
                size="xs"
                xstyle={phoneTouch.rail}
                disabled={editing.disabled}
                title={editing.reason ?? undefined}
                onClick={() => view.dispatch({ type: "edit" })}
              >
                <Pencil size={13} aria-hidden="true" />
                {t("review.edit")}
              </Button>
            ) : null}
            {windowControls}
          </>
        ) : undefined
      }
    >
      <div {...stylex.props(paneStyles.body)}>{body}</div>
    </PaneShell>
  );
}
