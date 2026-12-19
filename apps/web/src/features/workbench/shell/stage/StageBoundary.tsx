"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import {
  ErrorBoundary,
  ErrorBoundaryNotice,
} from "@/components/error-boundary";
import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { useStageMode } from "./stage-mode";

const s = stylex.create({
  failure: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: tokens.space2,
    padding: tokens.space3,
  },
  unavailable: {
    display: "grid",
    justifyItems: "center",
    alignContent: "center",
    gap: tokens.space3,
    minHeight: 0,
    height: "100%",
    paddingInline: tokens.space4,
    textAlign: "center",
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
});

export function StageUnavailable({ reset }: { readonly reset?: () => void }) {
  return (
    <div role={reset ? "alert" : "status"} {...stylex.props(s.unavailable)}>
      {reset
        ? "This view could not be displayed."
        : "No data is available in this view yet."}
      {reset ? (
        <Button size="sm" variant="secondary" onClick={reset}>
          {t("app.error.tryAgain")}
        </Button>
      ) : null}
    </div>
  );
}

/**
 * The last boundary under the Stage and Review: a failure in what they draw
 * around the panes (the review editor, the decision queue, the bridges) leaves
 * the canvas working and offers to close the Stage. A pane's own viewer is
 * caught inside its pane first.
 */
export function StageBoundary({
  onClose,
  children,
}: {
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}) {
  const mode = useStageMode();
  return (
    <ErrorBoundary
      boundary="stage"
      resetKeys={[mode]}
      fallback={({ error, reset }) =>
        mode === "use" ? (
          <StageUnavailable reset={reset} />
        ) : (
          <div {...stylex.props(s.failure)}>
            <ErrorBoundaryNotice boundary="stage" error={error} reset={reset} />
            <Button
              variant="secondary"
              size="xs"
              onClick={() => {
                onClose();
                reset();
              }}
            >
              {t("app.dialog.close")}
            </Button>
          </div>
        )
      }
    >
      {children}
    </ErrorBoundary>
  );
}
