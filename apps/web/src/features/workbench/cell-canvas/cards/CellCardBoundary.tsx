"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { ErrorBoundary } from "@/components/error-boundary";
import { Notice } from "@/components/ui/notice";
import { t } from "@/lib/i18n";

import type { CellCardKind } from "../cell-model";
import {
  CellCardShell,
  stopCardDrag,
  useResolvedCardState,
  type CellCardBaseProps,
} from "./CellOperatorCard";

const s = stylex.create({
  // Below the 23px strip, to the plate's lower edge.
  body: {
    position: "absolute",
    top: "23px",
    left: 0,
    right: 0,
    bottom: 0,
    boxSizing: "border-box",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    padding: "6px 8px",
    overflow: "hidden",
  },
});

/**
 * What a card that failed to render draws in its place: the real card shell
 * (header, drag, "⋯" menu with Remove) over a notice, so the card keeps its
 * place on the canvas and can still be moved or deleted. It has no ports, so
 * no pipe attaches to it.
 */
function CellErrorCard({
  base,
  kind,
  reset,
}: {
  readonly base: CellCardBaseProps;
  readonly kind: CellCardKind;
  readonly reset: () => void;
}) {
  const state = useResolvedCardState(base.card.id, base);
  return (
    <CellCardShell
      {...base}
      kind={kind}
      state={state}
      ports={[]}
      resizable={false}
      rootData={{ "data-card-error": "true" }}
    >
      <div {...stylex.props(s.body)} onPointerDown={stopCardDrag}>
        <Notice
          tone="danger"
          action={
            <Button variant="soft" size="xs" onClick={reset}>
              {t("app.error.tryAgain")}
            </Button>
          }
        >
          {t("app.error.card")}
        </Notice>
      </div>
    </CellCardShell>
  );
}

/**
 * Contains a render failure to one card: the rest of the canvas keeps
 * working. It resets on `resetKeys` (the card's artifact), not on every new
 * surface, so a card that keeps failing does not report on every drag frame.
 */
export function CellCardBoundary({
  base,
  kind,
  resetKeys,
  children,
}: {
  readonly base: CellCardBaseProps;
  readonly kind: CellCardKind;
  readonly resetKeys: readonly unknown[];
  readonly children: React.ReactNode;
}) {
  return (
    <ErrorBoundary
      boundary={`canvas ${kind} card`}
      resetKeys={[base.card.id, ...resetKeys]}
      fallback={({ reset }) => (
        <CellErrorCard base={base} kind={kind} reset={reset} />
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
