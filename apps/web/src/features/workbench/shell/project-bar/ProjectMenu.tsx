"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Archive,
  ArchiveRestore,
  ChevronDown,
  Copy,
  Download,
  FolderInput,
  History,
  Link,
  Pencil,
  Send,
  Trash2,
} from "lucide-react";

import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import type { ProjectAction } from "@/features/workspaces/project-action-dialogs";
import type { ProjectActionPermissions } from "@/features/workspaces/project-actions";
import { t } from "@/lib/i18n";

import { projectBarStyles as s } from "./project-bar.styles";

/** The saved Project's own actions; absent for a draft. */
export interface OpenProjectActions {
  readonly act: (action: ProjectAction) => void;
  readonly permissions: ProjectActionPermissions;
  readonly archived: boolean;
  readonly onVersionHistory: () => void;
}

export interface ProjectMenuProps {
  readonly canRename: boolean;
  readonly onRename: () => void;
  /** Absent until the Project is saved and a Graph is on screen. */
  readonly onCopyLink: (() => void) | null;
  /** Absent until the Project is saved. */
  readonly onExport: (() => void) | null;
  readonly actions: OpenProjectActions | null;
}

/**
 * The Project menu (§4 F2): Rename… · Version history… · Copy link to this
 * view · ─ · Duplicate project · Copy to another workspace… · Export project
 * file · Move to folder… · Archive · ─ · Delete project…. A missing
 * capability leaves the item disabled with "Only editors can do this."
 */
export function ProjectMenu({
  canRename,
  onRename,
  onCopyLink,
  onExport,
  actions,
}: ProjectMenuProps) {
  const readOnly = t("projects.readOnly");
  const gate = (allowed: boolean | undefined) =>
    allowed ? {} : { disabled: true, title: actions ? readOnly : undefined };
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
          icon={<History size={13} />}
          disabled={actions === null}
          onClick={() => actions?.onVersionHistory()}
        >
          {t("project.menu.versionHistory")}
        </MenuItem>
        <MenuItem
          icon={<Link size={13} />}
          disabled={onCopyLink === null}
          onClick={() => onCopyLink?.()}
        >
          {t("project.menu.copyLink")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Copy size={13} />}
          {...gate(actions?.permissions.canDuplicate)}
          onClick={() => actions?.act("duplicate")}
        >
          {t("project.menu.duplicate")}
        </MenuItem>
        <MenuItem
          icon={<Send size={13} />}
          disabled={actions === null}
          onClick={() => actions?.act("copy")}
        >
          {t("project.menu.copyToWorkspace")}
        </MenuItem>
        <MenuItem
          icon={<Download size={13} />}
          disabled={onExport === null}
          onClick={() => onExport?.()}
        >
          {t("project.menu.export")}
        </MenuItem>
        <MenuItem
          icon={<FolderInput size={13} />}
          {...gate(actions?.permissions.canEdit)}
          onClick={() => actions?.act("move")}
        >
          {t("project.menu.moveToFolder")}
        </MenuItem>
        <MenuItem
          icon={
            actions?.archived ? (
              <ArchiveRestore size={13} />
            ) : (
              <Archive size={13} />
            )
          }
          {...gate(actions?.permissions.canEdit)}
          onClick={() => actions?.act("archive")}
        >
          {t(
            actions?.archived
              ? "projects.menu.restore"
              : "project.menu.archive",
          )}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Trash2 size={13} />}
          danger
          {...gate(actions?.permissions.canDelete)}
          onClick={() => actions?.act("delete")}
        >
          {t("project.menu.delete")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
