"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { File as FileIcon, Layers, MoreHorizontal } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import {
  artifactContentUrl,
  artifactDownloadUrl,
  type PlacedLibraryItem,
} from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { triggerArtifactDownload } from "../../../artifacts/artifact-download";
import { isBrowserRenderableImage } from "../../../artifacts/side-panel/library-tree";
import type { StepChip } from "../steps/steps-model";
import { StatusChip } from "../steps/StatusChip";

import type { FileChipState, FileEntry } from "./project-files-model";

const s = stylex.create({
  row: {
    display: "grid",
    gridTemplateColumns: "1fr auto",
    alignItems: "start",
    gap: tokens.space1,
    paddingBlock: "6px",
    paddingInline: "8px 6px",
    borderRadius: tokens.radiusSm,
    ":hover": { backgroundColor: tokens.colorHover },
  },
  main: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "32px 1fr",
    alignItems: "start",
    gap: tokens.space2,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    outlineOffset: "2px",
  },
  thumb: {
    width: "32px",
    height: "32px",
    display: "grid",
    placeItems: "center",
    overflow: "hidden",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
  },
  thumbImage: { width: "100%", height: "100%", objectFit: "cover" },
  copy: { minWidth: 0, display: "grid", gap: "2px" },
  name: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  detail: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  chips: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: "4px 8px",
    marginTop: "2px",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  unused: { fontSize: tokens.fontSizeXs, color: tokens.colorSubtle },
});

const CHIP: Record<FileChipState, StepChip> = {
  processed: "upToDate",
  outOfDate: "outOfDate",
  notProcessed: "notRun",
  working: "working",
  failed: "failed",
  loading: "loading",
};

/** The Library item behind a single-file row, when the Library holds it. */
function singleItem(
  entry: FileEntry,
  itemsById: ReadonlyMap<string, PlacedLibraryItem>,
): PlacedLibraryItem | null {
  if (entry.kind !== "file") return null;
  return itemsById.get(entry.artifactIds[0] ?? "") ?? null;
}

/**
 * One file of *In this project* (§9.1): a 32px thumbnail, the name (the
 * Library's), its size or page count, and one processed chip per step that
 * reads it. A click shows where it is used; ⋯ holds the file's commands.
 */
export function FileRow({
  entry,
  workspaceId,
  itemsById,
  canEdit,
  onShow,
  onPlace,
  onUseInStep,
  onRename,
}: {
  readonly entry: FileEntry;
  readonly workspaceId: string;
  readonly itemsById: ReadonlyMap<string, PlacedLibraryItem>;
  readonly canEdit: boolean;
  readonly onShow: () => void;
  readonly onPlace: (item: PlacedLibraryItem) => void;
  readonly onUseInStep: (items: readonly PlacedLibraryItem[]) => void;
  readonly onRename: (item: PlacedLibraryItem) => void;
}) {
  const item = singleItem(entry, itemsById);
  const contentUrl = item
    ? artifactContentUrl(workspaceId, item.artifact.content_url)
    : null;
  const [imageFailed, setImageFailed] = React.useState(false);
  const showImage =
    item !== null &&
    contentUrl !== null &&
    !imageFailed &&
    isBrowserRenderableImage(item);
  const format = item?.artifact.download_formats?.[0]?.format ?? null;

  const entryItems = entry.artifactIds
    .map((id) => itemsById.get(id))
    .filter((found): found is PlacedLibraryItem => found !== undefined);
  const menu = [
    { key: "show", label: t("files.action.showUses"), run: onShow },
    canEdit && entryItems.length > 0
      ? {
          key: "useInStep",
          label: t("files.action.useInStep"),
          run: () => onUseInStep(entryItems),
        }
      : null,
    item && canEdit
      ? {
          key: "place",
          label: t("files.action.place"),
          run: () => onPlace(item),
        }
      : null,
    contentUrl
      ? {
          key: "open",
          label: t("files.action.openOriginal"),
          run: () => window.open(contentUrl, "_blank", "noopener"),
        }
      : null,
    item && format
      ? {
          key: "download",
          label: t("files.action.download"),
          run: () =>
            triggerArtifactDownload(
              artifactDownloadUrl(
                workspaceId,
                item.artifact.artifact_id,
                format,
              ),
            ),
        }
      : null,
    item && canEdit
      ? {
          key: "rename",
          label: t("files.action.rename"),
          run: () => onRename(item),
        }
      : null,
  ].filter((action) => action !== null);

  return (
    <div data-file-row={entry.key} {...stylex.props(s.row)}>
      <button
        type="button"
        data-file-row-main=""
        onClick={onShow}
        {...stylex.props(s.main, phoneTouch.on)}
      >
        <span aria-hidden="true" {...stylex.props(s.thumb)}>
          {showImage ? (
            /* eslint-disable-next-line @next/next/no-img-element -- artifact bytes have no predictable size for the image optimizer */
            <img
              src={contentUrl}
              alt=""
              loading="lazy"
              decoding="async"
              draggable={false}
              onError={() => setImageFailed(true)}
              {...stylex.props(s.thumbImage)}
            />
          ) : entry.kind === "list" ? (
            <Layers size={15} />
          ) : (
            <FileIcon size={15} />
          )}
        </span>
        <span {...stylex.props(s.copy)}>
          <span {...stylex.props(s.name)}>{entry.name}</span>
          {entry.detail ? (
            <span {...stylex.props(s.detail)}>{entry.detail}</span>
          ) : null}
          {entry.chips.length === 0 ? (
            <span {...stylex.props(s.unused)}>{t("files.state.notUsed")}</span>
          ) : (
            <span {...stylex.props(s.chips)}>
              {entry.chips.map((chip) => (
                <span
                  key={chip.nodeId}
                  data-file-chip={chip.state}
                  {...stylex.props(s.chip)}
                >
                  {chip.step}
                  <StatusChip chip={CHIP[chip.state]} label={chip.label} />
                </span>
              ))}
            </span>
          )}
        </span>
      </button>
      <Menu>
        <MenuTrigger
          render={
            <IconButton
              label={t("files.row.menu", { file: entry.name })}
              size="xs"
              xstyle={phoneTouch.square}
            />
          }
        >
          <MoreHorizontal size={14} />
        </MenuTrigger>
        <MenuContent align="end">
          {menu.map((action) => (
            <MenuItem key={action.key} onClick={action.run}>
              {action.label}
            </MenuItem>
          ))}
        </MenuContent>
      </Menu>
    </div>
  );
}
