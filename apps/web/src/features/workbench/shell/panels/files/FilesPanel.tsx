"use client";

import * as React from "react";
import { useItemsOf } from "../../../cell-canvas/use-node-progress";
import * as stylex from "@stylexjs/stylex";
import { FolderUp, Plus, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Select } from "@/components/ui/select";
import { phoneTouch } from "@/components/ui/touch-target";
import type { PlacedLibraryItem } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ExplorerSearch } from "../../../artifacts/side-panel/ExplorerSearch";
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
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    color: tokens.colorText,
  },
  filter: {
    flexShrink: 0,
    maxWidth: "48%",
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorMuted,
  },
  activeFilter: { color: tokens.colorTextEmphasis, fontWeight: 600 },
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

/** Project sources and named results, with the Workspace Library in its own tab. */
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

  const itemsOf = useItemsOf(scope === "project");
  const filtered = React.useMemo(() => {
    if (!files) return null;
    if (!itemsOf && filter === "all" && !query) return files.model;
    const input = files.modelInput;
    const graphs = itemsOf
      ? input.graphs.map((graph) =>
          graph.id === input.openGraphId ? { ...graph, itemsOf } : graph,
        )
      : input.graphs;
    return projectFilesModel({ ...input, graphs, filter, query });
  }, [files, filter, itemsOf, query]);

  // The draft and sandbox can show the Library without a saved project.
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
    <div key={panel.workspaceId} {...stylex.props(s.library)}>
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

  const canName = Boolean(files?.canEdit && files?.onNameResult);
  const empty =
    files !== undefined &&
    files.model.sections.every((section) => sectionIsEmpty(section, canName));
  const nothingShown =
    filtered !== null &&
    filtered.sections.every((section) => sectionIsEmpty(section, canName));
  const showFindRow =
    files !== undefined &&
    (files.model.count > 0 || query !== "" || filter !== "all");

  // Switching scope preserves the tree, selection, open stacks and scroll positions.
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
          {files.canEdit && scope === "project" ? (
            files.onAddFolder ? (
              <Menu>
                <MenuTrigger
                  render={
                    <Button variant="ghost" size="xs" xstyle={phoneTouch.on} />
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
                variant="ghost"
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
      <React.Activity
        mode={effectiveScope === "library" ? "visible" : "hidden"}
      >
        {library}
      </React.Activity>
      <React.Activity
        mode={effectiveScope === "project" ? "visible" : "hidden"}
      >
        {showFindRow ? (
          <ExplorerSearch
            label={t("files.filter.field")}
            clearLabel={t("files.filter.clear")}
            placeholder={t("files.filter.placeholder")}
            value={query}
            onChange={setQuery}
          >
            <Select
              aria-label={t("files.filter.label")}
              size="sm"
              value={filter}
              options={[
                { value: "all", label: t("files.filter.all") },
                { value: "sources", label: t("files.section.sources") },
                { value: "results", label: t("files.section.results") },
                {
                  value: "notProcessed",
                  label: t("files.filter.notProcessed"),
                },
                { value: "failed", label: t("files.filter.failed") },
                { value: "notUsed", label: t("files.filter.notUsed") },
              ]}
              onValueChange={(next) => setFilter(parseFilesFilter(next))}
              block={false}
              xstyle={[
                s.filter,
                filter !== "all" && s.activeFilter,
                phoneTouch.on,
              ]}
            />
          </ExplorerSearch>
        ) : null}

        {!files ? null : files.loading && empty ? (
          <PanelMessage>{t("files.loading")}</PanelMessage>
        ) : empty ? (
          <div {...stylex.props(s.empty)}>
            <PanelMessage>
              {files.canEdit ? t("files.empty") : t("files.empty.readOnly")}
            </PanelMessage>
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
          <div {...stylex.props(s.empty)}>
            <PanelMessage>{t("files.filter.none")}</PanelMessage>
            <Button
              variant="ghost"
              size="sm"
              xstyle={phoneTouch.on}
              onClick={() => {
                setFilter("all");
                setQuery("");
              }}
            >
              {t("files.filter.reset")}
            </Button>
          </div>
        ) : (
          <ProjectFilesList
            sections={filtered?.sections ?? []}
            filtering={query.trim() !== "" || filter !== "all"}
            workspaceId={panel.workspaceId}
            itemsById={files.itemsById}
            canEdit={files.canEdit}
            onShowUse={showUse}
            onNameResult={files.onNameResult}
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
        {files ? (
          <FilesFooter
            count={files.model.count}
            hasResults={files.model.count > files.model.usedArtifactIds.size}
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
      </React.Activity>
    </div>
  );
}

function parseFilesFilter(value: string): FilesFilter {
  if (
    value === "all" ||
    value === "sources" ||
    value === "results" ||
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
