"use client";

import * as React from "react";
import {
  Columns2,
  Maximize2,
  Minimize2,
  MoreHorizontal,
  Rows2,
  X,
} from "lucide-react";

import { IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import type { PaneMenuItem } from "./chrome-types";

/** Stage supplies its layout actions to every pane, including review slots. */
export const PaneMoveMenu = React.createContext<(() => React.ReactNode) | null>(
  null,
);

export interface PaneWindowControlActions {
  readonly maximized?: boolean;
  readonly onSplitRight?: () => void;
  readonly onSplitDown?: () => void;
  /**
   * The Stage is full: Split stays in the menu but is disabled, and its
   * tooltip says why, instead of the item vanishing.
   */
  readonly splitDisabled?: boolean;
  /** Why Split is disabled, shown as its tooltip. */
  readonly splitDisabledReason?: string;
  readonly onToggleMaximize?: () => void;
  readonly onClose?: () => void;
}

/**
 * Maximize at hand, and a `⋯` menu with what is used now and then: the pane's
 * own rare actions, Split right, Split down and Close. Layout is set up once in
 * a while and the data is read all session, so the header does not repeat four
 * window buttons on every pane.
 */
export function paneWindowControls(
  actions: PaneWindowControlActions,
  menuItems: readonly PaneMenuItem[] = [],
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
  const hasSplit = Boolean(onSplitRight || onSplitDown);
  const hasMenu = hasSplit || Boolean(onClose) || menuItems.length > 0;
  if (!onToggleMaximize && !hasMenu) return null;
  return (
    <>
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
      {hasMenu ? (
        <Menu>
          <MenuTrigger
            render={
              <IconButton
                label={t("stage.paneMenu")}
                size="sm"
                variant="ghost"
                data-pane-menu=""
              />
            }
          >
            <MoreHorizontal size={14} aria-hidden="true" />
          </MenuTrigger>
          <MenuContent align="end">
            {menuItems.map((item) =>
              item.checked === undefined ? (
                <MenuItem
                  key={item.id}
                  icon={item.icon}
                  title={item.description}
                  disabled={item.disabled}
                  data-pane-menu-item={item.id}
                  onClick={item.onSelect}
                >
                  {item.label}
                </MenuItem>
              ) : (
                <MenuCheckboxItem
                  key={item.id}
                  checked={item.checked}
                  title={item.description}
                  disabled={item.disabled}
                  data-pane-menu-item={item.id}
                  onCheckedChange={item.onSelect}
                >
                  {item.label}
                </MenuCheckboxItem>
              ),
            )}
            {menuItems.length > 0 && (hasSplit || onClose) ? (
              <MenuSeparator />
            ) : null}
            <PaneMoveMenu.Consumer>{(menu) => menu?.()}</PaneMoveMenu.Consumer>
            {onSplitRight ? (
              <MenuItem
                icon={<Columns2 size={14} />}
                title={splitTitle}
                disabled={splitDisabled}
                data-pane-menu-item="split-right"
                onClick={onSplitRight}
              >
                {t("stage.splitRight")}
              </MenuItem>
            ) : null}
            {onSplitDown ? (
              <MenuItem
                icon={<Rows2 size={14} />}
                title={splitTitle}
                disabled={splitDisabled}
                data-pane-menu-item="split-down"
                onClick={onSplitDown}
              >
                {t("stage.splitDown")}
              </MenuItem>
            ) : null}
            {hasSplit && onClose ? <MenuSeparator /> : null}
            {onClose ? (
              <MenuItem
                icon={<X size={14} />}
                data-pane-menu-item="close"
                onClick={onClose}
              >
                {t("stage.closePane")}
              </MenuItem>
            ) : null}
          </MenuContent>
        </Menu>
      ) : null}
    </>
  );
}
