"use client";

import {
  Archive,
  ArchiveRestore,
  Copy,
  Download,
  FolderInput,
  History,
  Link,
  Pencil,
  Save,
  Send,
  Trash2,
} from "lucide-react";

import { MenuItem, MenuSeparator } from "@/components/ui/menu";
import type { ProjectAction } from "@/features/workspaces/project-action-dialogs";
import type { ProjectActionPermissions } from "@/features/workspaces/project-actions";
import { t } from "@/lib/i18n";

/** The saved Project's own actions; absent for a draft. */
export interface OpenProjectActions {
  readonly act: (action: ProjectAction) => void;
  /** The same actions on another Project of this Workspace (a row of the Project crumb). */
  readonly actOn: (action: ProjectAction, projectId: string) => void;
  /** Whether that other Project is archived, for Archive / Restore. */
  readonly archivedOf: (projectId: string) => boolean;
  readonly permissions: ProjectActionPermissions;
  readonly archived: boolean;
  readonly onVersionHistory: () => void;
}

export interface ProjectActionItemsProps {
  /** The open Project: it also offers Version history and Copy link. */
  readonly open: boolean;
  readonly canRename: boolean;
  readonly onRename: () => void;
  /** Absent until the Project is saved and a Graph is on screen. */
  readonly onCopyLink: (() => void) | null;
  /** Absent until the Project is saved. */
  readonly onExport: (() => void) | null;
  readonly actions: OpenProjectActions | null;
  /** Present on a draft only: saves it now. */
  readonly onSaveDraft?: (() => void) | null;
  readonly canSaveDraft?: boolean;
}

/**
 * One Project's actions (§4 F2), under its ⋯ in the Project crumb: Rename… ·
 * Version history… · Copy link to this view (the open Project) · ─ ·
 * Duplicate project · Copy to another workspace… · Export project file · Move
 * to folder… · Archive · ─ · Delete project…. A missing capability leaves the
 * item disabled with an explanation specific to the action.
 */
export function ProjectActionItems({
  open,
  canRename,
  onRename,
  onCopyLink,
  onExport,
  actions,
  onSaveDraft = null,
  canSaveDraft = false,
}: ProjectActionItemsProps) {
  const gate = (allowed: boolean | undefined, title: string) =>
    allowed ? {} : { disabled: true, title: actions ? title : undefined };
  return (
    <>
      <MenuItem
        icon={<Pencil size={13} />}
        {...gate(canRename, t("projects.denied.rename"))}
        onClick={onRename}
      >
        {t("project.menu.rename")}
      </MenuItem>
      {onSaveDraft ? (
        <MenuItem
          icon={<Save size={13} />}
          disabled={!canSaveDraft}
          onClick={onSaveDraft}
        >
          {t("project.menu.saveNow")}
        </MenuItem>
      ) : null}
      {open ? (
        <>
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
        </>
      ) : null}
      <MenuSeparator />
      <MenuItem
        icon={<Copy size={13} />}
        {...gate(
          actions?.permissions.canDuplicate,
          t("projects.denied.duplicate"),
        )}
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
        {...gate(actions?.permissions.canEdit, t("projects.denied.move"))}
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
        {...gate(
          actions?.permissions.canEdit,
          t(
            actions?.archived
              ? "projects.denied.restore"
              : "projects.denied.archive",
          ),
        )}
        onClick={() => actions?.act("archive")}
      >
        {t(
          actions?.archived ? "projects.menu.restore" : "project.menu.archive",
        )}
      </MenuItem>
      <MenuSeparator />
      <MenuItem
        icon={<Trash2 size={13} />}
        danger
        {...gate(actions?.permissions.canDelete, t("projects.denied.delete"))}
        onClick={() => actions?.act("delete")}
      >
        {t("project.menu.delete")}
      </MenuItem>
    </>
  );
}
