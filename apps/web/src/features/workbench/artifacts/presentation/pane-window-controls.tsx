"use client";

import * as React from "react";
import { Columns2, Maximize2, Minimize2, Rows2, X } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { t } from "@/lib/i18n";

export interface PaneWindowControlActions {
  readonly maximized?: boolean;
  readonly onSplitRight?: () => void;
  readonly onSplitDown?: () => void;
  /**
   * The Stage is full: Split stays in its place but is disabled, and its
   * tooltip says why, instead of the buttons vanishing.
   */
  readonly splitDisabled?: boolean;
  /** Why Split is disabled, shown as its tooltip. */
  readonly splitDisabledReason?: string;
  readonly onToggleMaximize?: () => void;
  readonly onClose?: () => void;
}

/** Split, maximize and close, drawn only for the gestures a pane offers. */
export function paneWindowControls(
  actions: PaneWindowControlActions,
): React.ReactNode {
  const {
    maximized = false,
    onSplitRight,
    onSplitDown,
    splitDisabled = false,
    splitDisabledReason,
    onToggleMaximize,
    onClose,
  } = actions;
  const splitTitle =
    splitDisabled && splitDisabledReason ? splitDisabledReason : undefined;
  if (!onSplitRight && !onSplitDown && !onToggleMaximize && !onClose) {
    return null;
  }
  return (
    <>
      {onSplitRight ? (
        <IconButton
          label={t("stage.splitRight")}
          title={splitTitle}
          size="sm"
          variant="ghost"
          disabled={splitDisabled}
          onClick={onSplitRight}
        >
          <Columns2 size={14} aria-hidden="true" />
        </IconButton>
      ) : null}
      {onSplitDown ? (
        <IconButton
          label={t("stage.splitDown")}
          title={splitTitle}
          size="sm"
          variant="ghost"
          disabled={splitDisabled}
          onClick={onSplitDown}
        >
          <Rows2 size={14} aria-hidden="true" />
        </IconButton>
      ) : null}
      {onToggleMaximize ? (
        <IconButton
          label={maximized ? t("stage.restore") : t("stage.maximize")}
          size="sm"
          variant="ghost"
          onClick={onToggleMaximize}
        >
          {maximized ? (
            <Minimize2 size={14} aria-hidden="true" />
          ) : (
            <Maximize2 size={14} aria-hidden="true" />
          )}
        </IconButton>
      ) : null}
      {onClose ? (
        <IconButton
          label={t("stage.closePane")}
          size="sm"
          variant="ghost"
          onClick={onClose}
        >
          <X size={14} aria-hidden="true" />
        </IconButton>
      ) : null}
    </>
  );
}
