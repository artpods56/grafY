"use client";

import * as React from "react";
import {
  Archive,
  ArchiveRestore,
  Copy,
  Download,
  FolderInput,
  FolderOpen,
  MoreHorizontal,
  Pencil,
  Send,
  Star,
  StarOff,
  Trash2,
} from "lucide-react";

import { IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";

import type {
  ProjectAction,
  ProjectActionTarget,
} from "./project-action-dialogs";
import type { ProjectActionPermissions } from "./project-actions";

export interface ProjectRowMenuProps {
  readonly project: ProjectActionTarget;
  readonly permissions: ProjectActionPermissions;
  readonly onAction: (action: ProjectAction) => void;
  /** Controlled, so `.` on a focused row can open it. */
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
}

/**
 * The ⋯ of a Projects row (W4): Open · Rename… · Star/Unstar · Move to
 * folder… · Duplicate · Copy to another workspace… · Export project file ·
 * Archive/Restore · Delete…. A missing capability leaves the item disabled
 * with an explanation specific to the action.
 */
export function ProjectRowMenu({
  project,
  permissions,
  onAction,
  open,
  onOpenChange,
}: ProjectRowMenuProps) {
  const gate = (allowed: boolean, title: string) =>
    allowed ? {} : { disabled: true, title };
  return (
    <Menu open={open} onOpenChange={onOpenChange}>
      <MenuTrigger
        render={
          <IconButton
            label={t("projects.menu.label", { name: project.name })}
            variant="ghost"
            size="sm"
            xstyle={phoneTouch.square}
          />
        }
        onClick={(event) => event.stopPropagation()}
      >
        <MoreHorizontal size={15} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent
        aria-label={t("projects.menu.label", { name: project.name })}
        align="end"
      >
        <MenuItem
          icon={<FolderOpen size={13} />}
          onClick={() => onAction("open")}
        >
          {t("projects.menu.open")}
        </MenuItem>
        <MenuItem
          icon={<Pencil size={13} />}
          {...gate(permissions.canEdit, t("projects.denied.rename"))}
          onClick={() => onAction("rename")}
        >
          {t("projects.menu.rename")}
        </MenuItem>
        <MenuItem
          icon={project.starred ? <StarOff size={13} /> : <Star size={13} />}
          onClick={() => onAction("star")}
        >
          {t(project.starred ? "projects.menu.unstar" : "projects.menu.star")}
        </MenuItem>
        <MenuItem
          icon={<FolderInput size={13} />}
          {...gate(permissions.canEdit, t("projects.denied.move"))}
          onClick={() => onAction("move")}
        >
          {t("projects.menu.moveToFolder")}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Copy size={13} />}
          {...gate(permissions.canDuplicate, t("projects.denied.duplicate"))}
          onClick={() => onAction("duplicate")}
        >
          {t("projects.menu.duplicate")}
        </MenuItem>
        <MenuItem icon={<Send size={13} />} onClick={() => onAction("copy")}>
          {t("projects.menu.copyToWorkspace")}
        </MenuItem>
        <MenuItem
          icon={<Download size={13} />}
          onClick={() => onAction("export")}
        >
          {t("projects.menu.export")}
        </MenuItem>
        <MenuItem
          icon={
            project.archived ? (
              <ArchiveRestore size={13} />
            ) : (
              <Archive size={13} />
            )
          }
          {...gate(
            permissions.canEdit,
            t(
              project.archived
                ? "projects.denied.restore"
                : "projects.denied.archive",
            ),
          )}
          onClick={() => onAction("archive")}
        >
          {t(
            project.archived
              ? "projects.menu.restore"
              : "projects.menu.archive",
          )}
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Trash2 size={13} />}
          danger
          {...gate(permissions.canDelete, t("projects.denied.delete"))}
          onClick={() => onAction("delete")}
        >
          {t("projects.menu.delete")}
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}
