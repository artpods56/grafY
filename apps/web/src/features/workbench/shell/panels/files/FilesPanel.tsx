"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { FolderUp, Plus, Search, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Select } from "@/components/ui/select";
import { phoneTouch } from "@/components/ui/touch-target";
import type { PlacedLibraryItem } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { LibraryPanel } from "../../../artifacts/side-panel/LibraryPanel";
import { RenameDialog } from "../../dialogs/RenameDialog";
import { PanelHeader, PanelHeaderTab, PanelHeaderTabs } from "../panel-header";
import type { PanelContext } from "../panel-module";
import { PanelMessage } from "../PanelMessage";
import { usePanelSheet } from "../panel-sheet";

import { FilesFooter } from "./FilesFooter";
import { ProjectFilesList } from "./ProjectFilesList";
import {
  projectFilesModel,
  sectionIsEmpty,
  type FileUse,
  type FilesFilter,
} from "./project-files-model";

/** The stored scope (§9.1, ST1–ST3): device presentation only. */
export const FILES_SCOPE_KEY = "grafy-files-scope";

export type FilesScope = "project" | "library";

function readScope(): FilesScope | null {
  try {
    const stored = window.localStorage.getItem(FILES_SCOPE_KEY);
    return stored === "project" || stored === "library" ? stored : null;
  } catch {
    return null;
  }
}

/** The stored scope changes only through this panel, which holds its own. */
function subscribeNever(): () => void {
  return () => undefined;
}

function noScope(): null {
  return null;
}

function writeScope(scope: FilesScope): void {
  try {
    window.localStorage.setItem(FILES_SCOPE_KEY, scope);
  } catch {
    // A blocked store only forgets the scope.
  }
}

const s = stylex.create({
  root: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    color: tokens.colorText,
  },
  findRow: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
  },
  filter: { flexShrink: 0, width: "auto" },
  search: {
    flex: 1,
    minWidth: 0,
    height: "28px",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingInline: "8px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorDivider,
      ":focus-within": tokens.colorAccentBorder,
    },
    borderRadius: tokens.radiusSm,
    color: tokens.colorMuted,
  },
  searchInput: {
    minWidth: 0,
    flex: 1,
    height: "100%",
    borderWidth: 0,
    padding: 0,
    backgroundColor: "transparent",
    color: tokens.colorText,
    font: "inherit",
    fontSize: tokens.fontSizeSm,
    outline: "none",
    "::placeholder": { color: tokens.colorSubtle },
  },
  library: { flex: 1, minHeight: 0, display: "flex", flexDirection: "column" },
  empty: {
    display: "grid",
    justifyItems: "start",
    gap: tokens.space2,
    padding: tokens.space4,
  },
  emptyActions: { display: "flex", flexWrap: "wrap", gap: tokens.space2 },
  error: {
    margin: 0,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
    color: tokens.colorDanger,
    fontSize: tokens.fontSizeSm,
  },
});

/**
 * The Files panel (§9.1): ⇪ Add, the scope switch (*In this project* with
 * each file's processed state, or the Workspace *Library*), and in the first
 * scope a filter field and chips.
 */
export function FilesPanel(panel: PanelContext) {
  const files = panel.files;
  const sheet = usePanelSheet();
  const stored = React.useSyncExternalStore(subscribeNever, readScope, noScope);
  const [chosen, setChosen] = React.useState<FilesScope | null>(null);
  const scope: FilesScope = chosen ?? stored ?? "project";
  const setScope = (next: FilesScope) => {
    setChosen(next);
    writeScope(next);
  };
  const [filter, setFilter] = React.useState<FilesFilter>("all");
  const [query, setQuery] = React.useState("");
  const [renaming, setRenaming] = React.useState<PlacedLibraryItem | null>(
    null,
  );
  const [renameError, setRenameError] = React.useState<string | null>(null);

  const filtered = React.useMemo(
    () =>
      files ? projectFilesModel({ ...files.modelInput, filter, query }) : null,
    [files, filter, query],
  );

  // Without the shell's inputs (the draft, tests, the sandbox) Files is the
  // Library alone.
  const effectiveScope: FilesScope = files ? scope : "library";

  const showUse = (use: FileUse) => {
    sheet.lowerToHalf();
    files?.onShowUse(use);
  };
  const place = (items: readonly PlacedLibraryItem[]) => {
    sheet.lowerToHalf();
    files?.onPlace(items);
  };

  const library = (
    <div {...stylex.props(s.library)}>
      <LibraryPanel
        workspaceId={panel.workspaceId}
        // Saving an output and changing the Library are the same capability.
        canEdit={panel.canSave}
        embedded
        {...(files?.canEdit
          ? {
              onPlace: place,
              onUseInStep: (items: readonly PlacedLibraryItem[]) =>
                files.onUseInStep(items),
            }
          : {})}
        {...(files
          ? {
              onShowUses: (artifactId: string) => {
                sheet.lowerToHalf();
                files.onShowUses(artifactId);
              },
              usedArtifactIds: files.model.usedArtifactIds,
            }
          : {})}
      />
    </div>
  );

  const empty = files !== undefined && files.model.count === 0;
  const nothingShown =
    filtered !== null && filtered.sections.every(sectionIsEmpty);
  const showFindRow = files !== undefined && scope === "project" && !empty;

  return (
    <div {...stylex.props(s.root)} data-files-scope={effectiveScope}>
      {files ? (
        <PanelHeader>
          <PanelHeaderTabs label={t("files.scope.label")}>
            <PanelHeaderTab
              selected={scope === "project"}
              onSelect={() => setScope("project")}
              label={t("files.scope.project")}
              count={files.model.count}
            />
            <PanelHeaderTab
              selected={scope === "library"}
              onSelect={() => setScope("library")}
              label={t("files.scope.library")}
            />
          </PanelHeaderTabs>
          {files.canEdit ? (
            files.onAddFolder ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button
                      variant="secondary"
                      size="xs"
                      xstyle={phoneTouch.on}
                    />
                  }
                >
                  <Plus size={12} aria-hidden="true" />
                  {t("files.action.add")}
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem
                    icon={<Upload size={13} aria-hidden="true" />}
                    onClick={files.onAddFiles}
                  >
                    {t("files.action.addFiles")}
                  </MenuItem>
                  <MenuItem
                    icon={<FolderUp size={13} aria-hidden="true" />}
                    onClick={files.onAddFolder}
                  >
                    {t("upload.addFolder")}
                  </MenuItem>
                </MenuContent>
              </Menu>
            ) : (
              <Button
                variant="secondary"
                size="xs"
                xstyle={phoneTouch.on}
                onClick={files.onAddFiles}
              >
                <Plus size={12} aria-hidden="true" />
                {t("files.action.add")}
              </Button>
            )
          ) : null}
        </PanelHeader>
      ) : null}
      {showFindRow ? (
        <div {...stylex.props(s.findRow)}>
          <label {...stylex.props(s.search)}>
            <Search size={12} aria-hidden="true" />
            <input
              type="search"
              value={query}
              placeholder={t("files.filter.placeholder")}
              aria-label={t("files.filter.field")}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape" && query !== "") {
                  event.preventDefault();
                  event.stopPropagation();
                  setQuery("");
                }
              }}
              {...stylex.props(s.searchInput)}
            />
          </label>
          <Select
            aria-label={t("files.filter.label")}
            size="sm"
            value={filter}
            onChange={(event) =>
              setFilter(parseFilesFilter(event.target.value))
            }
            xstyle={s.filter}
          >
            <option value="all">{t("files.filter.all")}</option>
            <option value="notProcessed">
              {t("files.filter.notProcessed")}
            </option>
            <option value="failed">{t("files.filter.failed")}</option>
            <option value="notUsed">{t("files.filter.notUsed")}</option>
          </Select>
        </div>
      ) : null}

      {effectiveScope === "library" || !files ? (
        library
      ) : files.loading && files.model.count === 0 ? (
        <PanelMessage>{t("files.loading")}</PanelMessage>
      ) : empty ? (
        <div {...stylex.props(s.empty)}>
          <PanelMessage>{t("files.empty")}</PanelMessage>
          <span {...stylex.props(s.emptyActions)}>
            {files.canEdit ? (
              <Button
                variant="secondary"
                size="sm"
                xstyle={phoneTouch.on}
                onClick={files.onAddFiles}
              >
                {t("canvas.addFiles")}
              </Button>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              xstyle={phoneTouch.on}
              onClick={() => setScope("library")}
            >
              {t("files.action.chooseFromLibrary")}
            </Button>
          </span>
        </div>
      ) : nothingShown ? (
        <PanelMessage>{t("files.filter.none")}</PanelMessage>
      ) : (
        <ProjectFilesList
          sections={filtered?.sections ?? []}
          workspaceId={panel.workspaceId}
          itemsById={files.itemsById}
          canEdit={files.canEdit}
          onShowUse={showUse}
          onPlace={(item) => place([item])}
          onUseInStep={(items, cardId) => {
            sheet.lowerToHalf();
            files.onUseInStep(items, cardId);
          }}
          onRename={(item) => {
            setRenameError(null);
            setRenaming(item);
          }}
        />
      )}

      {renameError ? (
        <p role="alert" {...stylex.props(s.error)}>
          {renameError}
        </p>
      ) : null}
      {files && effectiveScope === "project" ? (
        <FilesFooter
          count={files.model.count}
          uploading={files.uploading}
          offline={files.offline}
        />
      ) : null}

      <RenameDialog
        open={renaming !== null}
        title={t("files.rename.title", {
          file: renaming ? nameOf(files, renaming) : "",
        })}
        label={t("files.rename.field")}
        initialName={renaming ? nameOf(files, renaming) : ""}
        onRename={(name) => {
          const target = renaming;
          if (!target || !files) return;
          const before = nameOf(files, target);
          files.onRename(target.artifact.artifact_id, name).catch(() => {
            setRenameError(t("files.rename.failed", { file: before }));
          });
        }}
        onOpenChange={(open) => {
          if (!open) setRenaming(null);
        }}
      />
    </div>
  );
}

function parseFilesFilter(value: string): FilesFilter {
  if (
    value === "all" ||
    value === "notProcessed" ||
    value === "failed" ||
    value === "notUsed"
  ) {
    return value;
  }
  return "all";
}
function nameOf(files: PanelContext["files"], item: PlacedLibraryItem): string {
  return (
    files?.modelInput.library.get(item.artifact.artifact_id)?.name ?? item.name
  );
}
