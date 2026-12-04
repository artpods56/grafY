"use client";

import * as stylex from "@stylexjs/stylex";
import { RefreshCw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type {
  GraphReadinessState,
  ProjectRoomStatus,
  ProjectRoomTerminalReason,
} from "../../collaboration";
import { roomBannerState } from "./notice-model";

interface RoomBannerProps {
  readonly readiness: GraphReadinessState;
  readonly status: ProjectRoomStatus;
  readonly terminalReason: ProjectRoomTerminalReason | null;
  readonly onRetry: () => void;
  readonly onReload: () => void;
}

/** Whether the room banner draws its 36px row (not only the hidden status). */
export function roomBannerShown(readiness: GraphReadinessState): boolean {
  return readiness !== "current";
}

/**
 * The room channel (§4 F1): a 36px banner under the project bar while the
 * room is stale or unavailable — "Showing the last saved version. Editing is
 * paused." with Try again and Reload. While the graph is current only the
 * visually hidden "Graph current" status renders (e2e reads it).
 */
export function RoomBanner({
  readiness,
  status,
  terminalReason,
  onRetry,
  onReload,
}: RoomBannerProps) {
  const state = roomBannerState(readiness, status, terminalReason);
  if (state.kind === "current") {
    return (
      <span
        role="status"
        aria-live="polite"
        {...stylex.props(s.visuallyHidden)}
      >
        {t("project.banner.current")}
      </span>
    );
  }

  return (
    <section
      role="status"
      aria-live="polite"
      data-room-banner="true"
      {...stylex.props(s.banner)}
    >
      <span {...stylex.props(s.message)}>{state.message}</span>
      {state.retry ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          xstyle={s.action}
          onClick={onRetry}
        >
          {t("project.banner.retry")}
        </Button>
      ) : null}
      {state.reload ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          xstyle={s.action}
          onClick={onReload}
        >
          <RefreshCw size={13} aria-hidden="true" />
          {t("project.banner.reload")}
        </Button>
      ) : null}
    </section>
  );
}

const s = stylex.create({
  banner: {
    height: "36px",
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingInline: "16px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorBorder,
    backgroundColor: tokens.colorWarningSoft,
    color: tokens.colorText,
    pointerEvents: "auto",
  },
  message: {
    flexGrow: 1,
    flexShrink: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
  },
  action: {
    flexShrink: 0,
  },
  visuallyHidden: {
    position: "absolute",
    width: "1px",
    height: "1px",
    margin: "-1px",
    padding: 0,
    overflow: "hidden",
    borderWidth: 0,
    clip: "rect(0, 0, 0, 0)",
    whiteSpace: "nowrap",
  },
});
