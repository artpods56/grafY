"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";

import { PaneMessage, ReviewArtifactView } from "./ReviewArtifactView";
import type { ReviewView } from "./review-view";
import { paneStyles } from "./SourcePane";

/**
 * The output's entry on screen (§8.2 Output pane): its reading at reading
 * size, a table or a picture, under "Original reading". Under Failed it says
 * why the page failed. Corrections (Edit, "✎ Corrected by …") arrive in 14b.
 */
export function OutputPane({ view }: { view: ReviewView }) {
  const entry = view.entryAt(view.state.index);
  const output = entry.output;
  let body: React.ReactNode;
  if (entry.failure) {
    body = (
      <PaneMessage>
        {entry.failure.reason
          ? t("review.failedReason", { reason: entry.failure.reason })
          : t("review.failedUnknown")}
      </PaneMessage>
    );
  } else if (output) {
    body = (
      <ReviewArtifactView
        workspaceId={view.workspaceId}
        artifact={output}
        previewKind={view.previewKindOf(output)}
        name={view.outputTitle}
      />
    );
  } else {
    body = <PaneMessage>{t("review.noOutput")}</PaneMessage>;
  }
  return (
    <section
      aria-label={view.outputTitle}
      data-review-pane="output"
      {...stylex.props(paneStyles.pane)}
    >
      <div {...stylex.props(paneStyles.head)}>
        <span {...stylex.props(paneStyles.headTitle)}>
          {t("review.outputHead", {
            output: view.outputTitle,
            state: t("review.original"),
          })}
        </span>
      </div>
      <div {...stylex.props(paneStyles.body)}>{body}</div>
    </section>
  );
}
