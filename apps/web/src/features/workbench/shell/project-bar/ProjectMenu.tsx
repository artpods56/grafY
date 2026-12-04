"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, Download, Link, Pencil } from "lucide-react";

import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import { projectBarStyles as s } from "./project-bar.styles";

export interface ProjectMenuProps {
  readonly canRename: boolean;
  readonly onRename: () => void;
  /** Absent until the Project is saved and a Graph is on screen. */
  readonly onCopyLink: (() => void) | null;
  /** Absent until the Project is saved. */
  readonly onExport: (() => void) | null;
}

/**
 * The Project menu (§4 F2), as far as slice 06a goes: Rename… · Copy link to
 * this view · Export project file. Duplicate, Copy to another workspace, Move to
 * folder, Archive, Delete and Version history arrive with slice 16; the
 * Projects row menu keeps them meanwhile.
 */
export function ProjectMenu({
  canRename,
  onRename,
  onCopyLink,
  onExport,
}: ProjectMenuProps) {
  return (
    <Menu>
      <MenuTrigger
        aria-label={t("project.menu.label")}
        {...stylex.props(s.trigger, s.touch)}
      >
        <ChevronDown
          size={14}
          aria-hidden="true"
          {...stylex.props(s.menuCaret)}
        />
      </MenuTrigger>
      <MenuContent aria-label={t("project.menu.label")}>
        <MenuItem
          icon={<Pencil size={13} />}
          disabled={!canRename}
          onClick={onRename}
        >
          {t("project.menu.rename")}
        </MenuItem>
        <MenuItem
          icon={<Link size={13} />}
          disabled={onCopyLink === null}
          onClick={() => onCopyLink?.()}
        >
          {t("project.menu.copyLink")}
        </MenuItem>
        <MenuItem
          icon={<Download size={13} />}
          disabled={onExport === null}
          onClick={() => onExport?.()}
        >
          {t("project.menu.export")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
