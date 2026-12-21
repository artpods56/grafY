"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { useSWRConfig } from "swr";
import { Check } from "lucide-react";

import { ErrorBoundary } from "@/components/error-boundary";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, TextInput } from "@/components/ui/field";
import { phoneTouch } from "@/components/ui/touch-target";
import { useProjectFolders } from "@/hooks/use-api";
import { type Workspace } from "@/lib/api";
import { createProjectFolder } from "@/lib/api/projects";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  copyProjectRemote,
  copyTargets,
  deleteProjectRemote,
  downloadProjectFile,
  moveProjectToFolder,
  renameProjectRemote,
  setProjectArchived,
  setProjectStarred,
} from "./project-actions";
import {
  mutateProjectSummary,
  type ProjectSummaryChange,
} from "./project-summary-mutation";
import { workspaceSelectorLabel } from "./workspace-context";

/** The longest name a Project takes (the server's cap). */
const NAME_MAX_LENGTH = 160;

/** One Project a menu acts on: a Projects row or the open Project. */
export interface ProjectActionTarget {
  readonly id: string;
  readonly name: string;
  readonly starred?: boolean;
  readonly archived?: boolean;
  readonly folderId?: string | null;
}

export type ProjectAction =
  | "open"
  | "rename"
  | "star"
  | "move"
  | "duplicate"
  | "copy"
  | "export"
  | "archive"
  | "delete";

/** A short message after an action, with at most one follow-up. */
export interface ProjectNotice {
  readonly message: string;
  readonly tone: "success" | "error";
  readonly action?: { readonly label: string; readonly onSelect: () => void };
}

type DialogState = {
  readonly kind: "rename" | "move" | "copy" | "delete";
  readonly project: ProjectActionTarget;
} | null;

export interface UseProjectActionsOptions {
  readonly workspace: Workspace;
  readonly workspaces: readonly Workspace[];
  /** Re-read whatever lists the actions changed. */
  readonly onChanged: () => unknown;
  readonly notify: (notice: ProjectNotice) => void;
  /** Open a Project (in this or another Workspace). */
  readonly onOpen: (workspaceSlug: string, projectId: string) => void;
  /**
   * The Project open on screen, when the actions run inside one: only it
   * renames through `onRename` and leaves through `onDeleted`. Any other
   * Project (a row of the Project crumb) renames and deletes like a Projects row.
   */
  readonly openProjectId?: string | null;
  /** After the open Project is deleted: it leaves for the Projects list (R7). */
  readonly onDeleted?: (project: ProjectActionTarget) => void;
  /** The open Project renames through its room instead of a fresh head. */
  readonly onRename?: (name: string) => void;
}

const s = stylex.create({
  form: { display: "flex", flexDirection: "column", gap: tokens.space4 },
  message: {
    margin: 0,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.5,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "flex-end",
    gap: tokens.space2,
  },
  choices: {
    display: "grid",
    gap: "2px",
    maxHeight: "40vh",
    overflowY: "auto",
  },
  choice: { justifyContent: "flex-start" },
  newFolder: {
    display: "flex",
    alignItems: "flex-end",
    gap: tokens.space2,
  },
  grow: { flex: 1, minWidth: 0 },
});

// The Projects page and the open Project can hand off a pending write on navigation.
const pendingWrites = new Map<
  string,
  { workspaceId: string; operation: Promise<void>; starred?: boolean }
>();

/**
 * The Project actions of the row menu (W4) and the Project menu (F2), with
 * their kit dialogs: Rename, Move to folder, Copy to another workspace and
 * Delete ask first; Star, Duplicate, Export and Archive act at once and say
 * so in a notice.
 */
export function useProjectActions({
  workspace,
  workspaces,
  onChanged,
  notify,
  onOpen,
  openProjectId = null,
  onDeleted,
  onRename,
}: UseProjectActionsOptions) {
  const [dialog, setDialog] = React.useState<DialogState>(null);
  // These dialogs open from a key or a menu item, not a Base UI trigger, so
  // nothing hands focus back on close. Remember the opener ourselves.
  const openerRef = React.useRef<HTMLElement | null>(null);
  const workspaceName = workspaceSelectorLabel(workspace);

  const { mutate } = useSWRConfig();
  const attempt = React.useCallback(
    async (work: () => Promise<void>, change?: ProjectSummaryChange) => {
      const previous = change ? pendingWrites.get(change.id) : undefined;
      const operation = change
        ? (previous?.operation ?? Promise.resolve())
            .catch(() => undefined)
            .then(() =>
              mutateProjectSummary(mutate, workspace.id, change, work),
            )
        : work();
      if (change) {
        pendingWrites.set(change.id, {
          workspaceId: workspace.id,
          operation,
          starred: "starred" in change ? change.starred : previous?.starred,
        });
      }
      try {
        await operation;
      } catch (error: unknown) {
        notify({
          tone: "error",
          message:
            error instanceof Error && error.message
              ? error.message
              : t("projects.actionFailed"),
        });
      } finally {
        if (change && pendingWrites.get(change.id)?.operation === operation) {
          pendingWrites.delete(change.id);
        }
        // Batch optimistic writes in this Workspace. Actions like Duplicate
        // have no optimistic row and need their own refresh immediately.
        if (
          !change ||
          ![...pendingWrites.values()].some(
            (write) => write.workspaceId === workspace.id,
          )
        ) {
          await onChanged();
        }
      }
    },
    [mutate, notify, onChanged, workspace.id],
  );

  const act = React.useCallback(
    (action: ProjectAction, project: ProjectActionTarget) => {
      switch (action) {
        case "open":
          onOpen(workspace.slug, project.id);
          return;
        case "rename":
        case "move":
        case "copy":
        case "delete":
          openerRef.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
          setDialog({ kind: action, project });
          return;
        case "star": {
          const starred = !(
            pendingWrites.get(project.id)?.starred ?? project.starred
          );
          void attempt(
            () => setProjectStarred(workspace.id, project.id, starred),
            { id: project.id, starred },
          );
          return;
        }
        case "export":
          void attempt(() =>
            downloadProjectFile(workspace.id, project.id, project.name),
          );
          return;
        case "duplicate":
          void attempt(async () => {
            const copy = await copyProjectRemote(
              workspace.id,
              project,
              workspace.id,
            );
            notify({
              tone: "success",
              message: t("projects.duplicated", { name: copy.name }),
              action: {
                label: t("projects.open"),
                onSelect: () => onOpen(workspace.slug, copy.id),
              },
            });
          });
          return;
        case "archive": {
          const archived = !project.archived;
          void attempt(
            async () => {
              await setProjectArchived(workspace.id, project.id, archived);
              notify({
                tone: "success",
                message: t(
                  archived ? "projects.archived" : "projects.unarchived",
                  { name: project.name },
                ),
                action: {
                  label: t("projects.undo"),
                  onSelect: () =>
                    void attempt(
                      () =>
                        setProjectArchived(workspace.id, project.id, !archived),
                      { id: project.id, archived: !archived },
                    ),
                },
              });
            },
            { id: project.id, archived },
          );
          return;
        }
      }
    },
    [attempt, notify, onOpen, workspace.id, workspace.slug],
  );

  const close = () => setDialog(null);
  // A menu item is gone by now, so fall back to Base UI's default then.
  const restoreFocus = () =>
    openerRef.current?.isConnected ? openerRef.current : true;
  const project = dialog?.project ?? null;

  const dialogs = (
    <ErrorBoundary
      boundary="project action dialogs"
      resetKeys={[dialog]}
      fallback={({ reset }) => (
        <Dialog
          open={dialog !== null}
          onOpenChange={(open) => {
            if (open) return;
            close();
            reset();
          }}
        >
          <DialogContent size="compact" closeLabel={t("projects.cancel")}>
            <DialogHeader>
              <DialogTitle>{t("app.error.dialog.title")}</DialogTitle>
            </DialogHeader>
            <DialogBody>
              <div {...stylex.props(s.form)}>
                <p {...stylex.props(s.message)}>{t("app.error.dialog.body")}</p>
                <div {...stylex.props(s.actions)}>
                  <Button
                    variant="secondary"
                    xstyle={phoneTouch.on}
                    autoFocus
                    onClick={() => {
                      close();
                      reset();
                    }}
                  >
                    {t("app.dialog.close")}
                  </Button>
                </div>
              </div>
            </DialogBody>
          </DialogContent>
        </Dialog>
      )}
    >
      <Dialog
        open={dialog?.kind === "rename"}
        onOpenChange={(open) => (open ? null : close())}
      >
        <DialogContent
          size="compact"
          closeLabel={t("projects.cancel")}
          finalFocus={restoreFocus}
        >
          <DialogHeader>
            <DialogTitle>{t("projects.rename.title")}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            {dialog?.kind === "rename" && project ? (
              <RenameForm
                initialName={project.name}
                onCancel={close}
                onSubmit={(name) => {
                  close();
                  if (name === project.name) return;
                  if (onRename && project.id === openProjectId) {
                    onRename(name);
                    return;
                  }
                  void attempt(
                    () => renameProjectRemote(workspace.id, project, name),
                    { id: project.id, name },
                  );
                }}
              />
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog?.kind === "move"}
        onOpenChange={(open) => (open ? null : close())}
      >
        <DialogContent
          size="compact"
          closeLabel={t("projects.cancel")}
          finalFocus={restoreFocus}
        >
          <DialogHeader>
            <DialogTitle>
              {t("projects.move.title", { name: project?.name ?? "" })}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            {dialog?.kind === "move" && project ? (
              <MoveForm
                workspaceId={workspace.id}
                current={project.folderId ?? null}
                onCancel={close}
                onMove={(folderId, folderName) => {
                  close();
                  void attempt(async () => {
                    await moveProjectToFolder(
                      workspace.id,
                      project.id,
                      folderId,
                    );
                    notify({
                      tone: "success",
                      message: t("projects.moved", {
                        name: project.name,
                        folder: folderName,
                      }),
                    });
                  });
                }}
              />
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog?.kind === "copy"}
        onOpenChange={(open) => (open ? null : close())}
      >
        <DialogContent
          size="compact"
          closeLabel={t("projects.cancel")}
          finalFocus={restoreFocus}
        >
          <DialogHeader>
            <DialogTitle>
              {t("projects.copy.title", { name: project?.name ?? "" })}
            </DialogTitle>
            <DialogDescription>
              {t("projects.copy.note", { workspace: workspaceName })}
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            {dialog?.kind === "copy" && project ? (
              <CopyForm
                targets={copyTargets(workspaces, workspace.id)}
                onCancel={close}
                onCopy={(target) => {
                  close();
                  void attempt(async () => {
                    const copy = await copyProjectRemote(
                      workspace.id,
                      project,
                      target.id,
                    );
                    notify({
                      tone: "success",
                      message: t("projects.copied", {
                        name: copy.name,
                        workspace: workspaceSelectorLabel(target),
                      }),
                      action: {
                        label: t("projects.open"),
                        onSelect: () => onOpen(target.slug, copy.id),
                      },
                    });
                  });
                }}
              />
            ) : null}
          </DialogBody>
        </DialogContent>
      </Dialog>

      <Dialog
        open={dialog?.kind === "delete"}
        onOpenChange={(open) => (open ? null : close())}
      >
        <DialogContent
          size="compact"
          closeLabel={t("projects.cancel")}
          finalFocus={restoreFocus}
        >
          <DialogHeader>
            <DialogTitle>{t("projects.delete.title")}</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div {...stylex.props(s.form)}>
              <p {...stylex.props(s.message)}>
                {t("projects.delete.confirm", {
                  name: project?.name ?? "",
                  workspace: workspaceName,
                })}
              </p>
              <div {...stylex.props(s.actions)}>
                <Button
                  variant="secondary"
                  xstyle={phoneTouch.on}
                  onClick={close}
                >
                  {t("projects.cancel")}
                </Button>
                <Button
                  variant="danger"
                  xstyle={phoneTouch.on}
                  onClick={() => {
                    const target = project;
                    close();
                    if (!target) return;
                    void attempt(
                      async () => {
                        await deleteProjectRemote(workspace.id, target);
                        notify({
                          tone: "success",
                          message: t("projects.deleted", { name: target.name }),
                        });
                        if (target.id === openProjectId) onDeleted?.(target);
                      },
                      { id: target.id, trash: true },
                    );
                  }}
                >
                  {t("projects.delete.action")}
                </Button>
              </div>
            </div>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </ErrorBoundary>
  );

  return { act, dialogs };
}

function RenameForm({
  initialName,
  onCancel,
  onSubmit,
}: {
  initialName: string;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = React.useState(initialName);
  const trimmed = name.trim().slice(0, NAME_MAX_LENGTH);
  return (
    <form
      {...stylex.props(s.form)}
      onSubmit={(event) => {
        event.preventDefault();
        if (trimmed !== "") onSubmit(trimmed);
      }}
    >
      <Field label={t("projects.rename.field")}>
        <TextInput
          autoFocus
          value={name}
          maxLength={NAME_MAX_LENGTH}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </Field>
      <div {...stylex.props(s.actions)}>
        <Button
          type="button"
          variant="secondary"
          xstyle={phoneTouch.on}
          onClick={onCancel}
        >
          {t("projects.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          xstyle={phoneTouch.on}
          disabled={trimmed === ""}
        >
          {t("projects.rename.save")}
        </Button>
      </div>
    </form>
  );
}

function MoveForm({
  workspaceId,
  current,
  onCancel,
  onMove,
}: {
  workspaceId: string;
  current: string | null;
  onCancel: () => void;
  onMove: (folderId: string | null, folderName: string) => void;
}) {
  const { data, mutate } = useProjectFolders(workspaceId);
  const [newName, setNewName] = React.useState("");
  const [creating, setCreating] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const folders = [...(data?.folders ?? [])].sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const options = [
    { id: null as string | null, name: t("projects.move.none") },
    ...folders.map((folder) => ({ id: folder.id, name: folder.name })),
  ];
  return (
    <div {...stylex.props(s.form)}>
      <div role="list" {...stylex.props(s.choices)}>
        {options.map((option) => (
          <Button
            key={option.id ?? "none"}
            role="listitem"
            variant="ghost"
            xstyle={[s.choice, phoneTouch.on]}
            onClick={() => onMove(option.id, option.name)}
          >
            {option.id === current ? (
              <Check size={14} aria-hidden="true" />
            ) : null}
            {option.name}
          </Button>
        ))}
      </div>
      <form
        {...stylex.props(s.newFolder)}
        onSubmit={(event) => {
          event.preventDefault();
          const name = newName.trim();
          if (!name || creating) return;
          setCreating(true);
          setError(null);
          createProjectFolder(workspaceId, name)
            .then(async (folder) => {
              await mutate();
              onMove(folder.id, folder.name);
            })
            .catch((caught: unknown) => {
              setError(
                caught instanceof Error && caught.message
                  ? caught.message
                  : t("projects.actionFailed"),
              );
            })
            .finally(() => setCreating(false));
        }}
      >
        <Field
          label={t("projects.move.newFolder")}
          error={error ?? undefined}
          xstyle={s.grow}
        >
          <TextInput
            value={newName}
            maxLength={NAME_MAX_LENGTH}
            onChange={(event) => setNewName(event.currentTarget.value)}
          />
        </Field>
        <Button
          type="submit"
          variant="secondary"
          xstyle={phoneTouch.on}
          disabled={newName.trim() === "" || creating}
        >
          {t("projects.move.create")}
        </Button>
      </form>
      <div {...stylex.props(s.actions)}>
        <Button variant="secondary" xstyle={phoneTouch.on} onClick={onCancel}>
          {t("projects.cancel")}
        </Button>
      </div>
    </div>
  );
}

function CopyForm({
  targets,
  onCancel,
  onCopy,
}: {
  targets: readonly Workspace[];
  onCancel: () => void;
  onCopy: (target: Workspace) => void;
}) {
  return (
    <div {...stylex.props(s.form)}>
      {targets.length === 0 ? (
        <p {...stylex.props(s.message)}>{t("projects.copy.noTargets")}</p>
      ) : (
        <div role="list" {...stylex.props(s.choices)}>
          {targets.map((target) => (
            <Button
              key={target.id}
              role="listitem"
              variant="ghost"
              xstyle={[s.choice, phoneTouch.on]}
              onClick={() => onCopy(target)}
            >
              {t("projects.copy.to", {
                workspace: workspaceSelectorLabel(target),
              })}
            </Button>
          ))}
        </div>
      )}
      <div {...stylex.props(s.actions)}>
        <Button variant="secondary" xstyle={phoneTouch.on} onClick={onCancel}>
          {t("projects.cancel")}
        </Button>
      </div>
    </div>
  );
}
