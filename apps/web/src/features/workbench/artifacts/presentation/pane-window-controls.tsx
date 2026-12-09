"use client";

import * as React from "react";
import { Columns2, Maximize2, Minimize2, Rows2, X } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { t } from "@/lib/i18n";

export interface PaneWindowControlActions {
  readonly maximized?: boolean;
  readonly onSplitRight?: () => void;
  readonly onSplitDown?: () => void;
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
    onToggleMaximize,
    onClose,
  } = actions;
  if (!onSplitRight && !onSplitDown && !onToggleMaximize && !onClose) {
    return null;
  }
  return (
    <>
      {onSplitRight ? (
        <IconButton
          label={t("stage.splitRight")}
          size="sm"
          variant="ghost"
          onClick={onSplitRight}
        >
          <Columns2 size={14} aria-hidden="true" />
        </IconButton>
      ) : null}
      {onSplitDown ? (
        <IconButton
          label={t("stage.splitDown")}
          size="sm"
          variant="ghost"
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
