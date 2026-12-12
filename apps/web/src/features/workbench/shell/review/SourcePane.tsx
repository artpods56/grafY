"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { PaneShell } from "../../artifacts/presentation/PaneShell";
import { PaneMessage, ReviewArtifactView } from "./ReviewArtifactView";
import type { ReviewView } from "./review-view";

export const paneStyles = stylex.create({
  pane: {
    display: "grid",
    gridTemplateRows: "36px minmax(0, 1fr)",
    minWidth: 0,
    minHeight: 0,
    backgroundColor: tokens.colorSurface,
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
    paddingInline: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
  headTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  note: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  body: {
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
    overflow: "hidden",
    position: "relative",
  },
});

/**
 * The source of the entry on screen (§8.2 Source pane): the scan by default,
 * any upstream level through "Source ▾". With no proven source it says so;
 * a level picked by hand pages alongside by position and is marked.
 */
export function SourcePane({
  view,
  onShowEarlier,
  windowControls,
  onHeaderDragStart,
}: {
  view: ReviewView;
  /** Compare is on: brings the earlier output back in the scan's place. */
  onShowEarlier?: () => void;
  /** Stage split, maximize and close, drawn with this pane's own actions. */
  windowControls?: React.ReactNode;
  /** A press on the header that may drag this pane elsewhere in the Stage. */
  onHeaderDragStart?: (event: React.PointerEvent<HTMLElement>) => void;
}) {
  const entry = view.entryAt(view.state.index);
  const level = view.levels.find(
    (candidate) => candidate.key === view.sourceLevel,
  );
  const source = entry.source;
  return (
    <PaneShell
      ariaLabel={t("review.source")}
      onHeaderDragStart={onHeaderDragStart}
      markers={{ "review-pane": "source" }}
      headerLeading={
        view.levels.length > 0 ? (
          <Menu>
            <MenuTrigger
              render={
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={t("review.sourceMenu", {
                    level: level?.title ?? t("review.source"),
                  })}
                />
              }
            >
              <span {...stylex.props(paneStyles.headTitle)}>
                {level?.title ?? t("review.source")}
              </span>
              <ChevronDown size={12} aria-hidden="true" />
            </MenuTrigger>
            <MenuContent align="start">
              <MenuRadioGroup value={view.sourceLevel ?? ""}>
                {view.levels.map((candidate) => (
                  <MenuRadioItem
                    key={candidate.key}
                    value={candidate.key}
                    onClick={() => view.onPickSource(candidate.key)}
                  >
                    {candidate.title}
                  </MenuRadioItem>
                ))}
              </MenuRadioGroup>
            </MenuContent>
          </Menu>
        ) : (
          <span {...stylex.props(paneStyles.headTitle)}>
            {t("review.source")}
          </span>
        )
      }
      headerMeta={
        source && !entry.sourceAligned ? (
          <span {...stylex.props(paneStyles.note)}>
            {t("review.unaligned")}
          </span>
        ) : undefined
      }
      headerActions={
        onShowEarlier || windowControls ? (
          <>
            {onShowEarlier ? (
              <Button variant="ghost" size="xs" onClick={onShowEarlier}>
                {t("review.compare.earlier")}
              </Button>
            ) : null}
            {windowControls}
          </>
        ) : undefined
      }
    >
      <div {...stylex.props(paneStyles.body)}>
        {source ? (
          <ReviewArtifactView
            workspaceId={view.workspaceId}
            artifact={source}
            previewKind={view.previewKindOf(source)}
            name={level?.title ?? t("review.source")}
          />
        ) : (
          <PaneMessage>{t("review.noSource")}</PaneMessage>
        )}
      </div>
    </PaneShell>
  );
}
