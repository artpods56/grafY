"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { phoneTouch } from "@/components/ui/touch-target";
import type { LibraryFolder } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  addFilesReducer,
  initialAddFilesState,
  orderedEntries,
  sharesOneKind,
  type AddFilesEntry,
  type AddFilesFolder,
  type AddFilesLayout,
  type AddFilesOrder,
} from "./add-files-reducer";
import { frameDialogStyles as frame } from "./dialogs.styles";

const s = stylex.create({
  choices: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space2,
    margin: 0,
    padding: 0,
    borderWidth: 0,
  },
  legend: {
    padding: 0,
    marginBottom: tokens.space2,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorText,
  },
  choice: {
    display: "grid",
    gridTemplateColumns: "auto 1fr",
    columnGap: tokens.space2,
    alignItems: "start",
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
    cursor: "pointer",
  },
  choiceDisabled: { color: tokens.colorTextDisabled, cursor: "not-allowed" },
  radio: { margin: 0, marginTop: "3px" },
  hint: {
    gridColumn: 2,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
});

export interface AddFilesRequest {
  readonly entries: readonly AddFilesEntry[];
  /** The picked or dropped folder's name, which names the Library folder. */
  readonly folderName: string | null;
}

export interface AddFilesChoice {
  readonly files: readonly File[];
  readonly layout: AddFilesLayout;
  readonly folder: AddFilesFolder;
}

export interface AddFilesDialogProps {
  readonly request: AddFilesRequest | null;
  readonly projectName: string;
  /** The Library's folders, to file the uploads in one. */
  readonly folders: readonly LibraryFolder[];
  readonly onAdd: (choice: AddFilesChoice) => void;
  readonly onClose: () => void;
}

/** "Add {n} files" (§9.3): as one list, as cards, or one list per kind. */
export function AddFilesDialog({
  request,
  projectName,
  folders,
  onAdd,
  onClose,
}: AddFilesDialogProps) {
  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>
            {t("upload.title", { count: request?.entries.length ?? 0 })}
          </DialogTitle>
        </DialogHeader>
        <DialogBody>
          {request ? (
            <AddFilesForm
              request={request}
              projectName={projectName}
              folders={folders}
              onCancel={onClose}
              onAdd={(choice) => {
                onClose();
                onAdd(choice);
              }}
            />
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function folderValue(folder: AddFilesFolder): string {
  if (folder.kind === "none") return "none";
  if (folder.kind === "existing") return `id:${folder.id}`;
  return `name:${folder.name}`;
}

function AddFilesForm({
  request,
  projectName,
  folders,
  onCancel,
  onAdd,
}: {
  readonly request: AddFilesRequest;
  readonly projectName: string;
  readonly folders: readonly LibraryFolder[];
  readonly onCancel: () => void;
  readonly onAdd: (choice: AddFilesChoice) => void;
}) {
  const [state, dispatch] = React.useReducer(
    addFilesReducer,
    request,
    (initial) =>
      initialAddFilesState(initial.entries, {
        projectName,
        folderName: initial.folderName,
      }),
  );
  const oneKind = sharesOneKind(state.entries);

  // The named folder first (created if missing), then the Library's root
  // folders, then no folder.
  const roots = folders.filter((folder) => folder.parent_id === null);
  const named = state.folder.kind === "named" ? state.folder.name : null;
  const namedExists =
    named !== null &&
    roots.some(
      (folder) =>
        folder.name.localeCompare(named, undefined, {
          sensitivity: "base",
        }) === 0,
    );
  const folderOptions: { value: string; label: string }[] = [];
  const defaultName = request.folderName?.trim() || projectName.trim();
  if (defaultName && !namedExists) {
    folderOptions.push({
      value: `name:${defaultName}`,
      label: t("upload.newFolder", { name: defaultName }),
    });
  }
  for (const folder of roots) {
    folderOptions.push({
      value:
        named !== null &&
        folder.name.localeCompare(named, undefined, {
          sensitivity: "base",
        }) === 0
          ? `name:${named}`
          : `id:${folder.folder_id}`,
      label: folder.name,
    });
  }
  folderOptions.push({ value: "none", label: t("upload.noFolder") });

  const layouts: {
    value: AddFilesLayout;
    label: string;
    hint?: string;
    disabled?: boolean;
  }[] = [
    {
      value: "list",
      label: t("upload.asList"),
      hint: oneKind ? t("upload.asListHint") : t("upload.mixedHint"),
      disabled: !oneKind,
    },
    { value: "cards", label: t("upload.asCards") },
    { value: "perKind", label: t("upload.perKind") },
  ];

  return (
    <form
      {...stylex.props(frame.form)}
      data-add-files-dialog=""
      onSubmit={(event) => {
        event.preventDefault();
        onAdd({
          files: orderedEntries(state).map((entry) => entry.file),
          layout: state.layout,
          folder: state.folder,
        });
      }}
    >
      <fieldset {...stylex.props(s.choices)}>
        <legend {...stylex.props(s.legend)}>{t("upload.layout")}</legend>
        {layouts.map((option) => (
          <label
            key={option.value}
            {...stylex.props(
              s.choice,
              phoneTouch.on,
              option.disabled ? s.choiceDisabled : null,
            )}
          >
            <input
              type="radio"
              name="add-files-layout"
              value={option.value}
              checked={state.layout === option.value}
              disabled={option.disabled}
              onChange={() =>
                dispatch({ type: "layout", layout: option.value })
              }
              {...stylex.props(s.radio)}
            />
            <span>{option.label}</span>
            {option.hint ? (
              <span {...stylex.props(s.hint)}>{option.hint}</span>
            ) : null}
          </label>
        ))}
      </fieldset>
      <Field label={t("upload.folder")}>
        <Select
          block
          xstyle={phoneTouch.on}
          value={folderValue(state.folder)}
          onChange={(event) => {
            const value = event.currentTarget.value;
            const folder: AddFilesFolder =
              value === "none"
                ? { kind: "none" }
                : value.startsWith("id:")
                  ? { kind: "existing", id: value.slice(3) }
                  : { kind: "named", name: value.slice(5) };
            dispatch({ type: "folder", folder });
          }}
        >
          {folderOptions.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={t("upload.order")}>
        <Select
          block
          xstyle={phoneTouch.on}
          value={state.order}
          onChange={(event) =>
            dispatch({
              type: "order",
              order: event.currentTarget.value as AddFilesOrder,
            })
          }
        >
          <option value="name">{t("upload.order.name")}</option>
          <option value="selected">{t("upload.order.selected")}</option>
        </Select>
      </Field>
      <div {...stylex.props(frame.actions)}>
        <Button
          type="button"
          variant="secondary"
          xstyle={phoneTouch.on}
          onClick={onCancel}
        >
          {t("upload.cancel")}
        </Button>
        <Button type="submit" variant="primary" xstyle={phoneTouch.on}>
          {t("upload.add")}
        </Button>
      </div>
    </form>
  );
}
