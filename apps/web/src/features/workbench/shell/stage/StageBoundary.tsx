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

const s = stylex.create({
  failure: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-start",
    gap: tokens.space2,
    padding: tokens.space3,
  },
});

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
  return (
    <ErrorBoundary
      boundary="stage"
      fallback={({ error, reset }) => (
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
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
