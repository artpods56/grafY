"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronRight,
  File as FileIcon,
  Layers,
  MoreHorizontal,
} from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { type PlacedLibraryItem } from "@/lib/api";
import { artifactContentUrl, artifactDownloadUrl } from "@/lib/api/artifacts";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { triggerArtifactDownload } from "../../../artifacts/artifact-download";
import { isBrowserRenderableImage } from "../../../artifacts/side-panel/library-tree";
import { FlowMark } from "../flow/FlowMark";
import { ChildRailGutter } from "../flow/RailGutter";
import type { StepChip } from "../steps/steps-model";

import type {
  FileChip,
  FileChipState,
  FileEntry,
  FileStackPage,
} from "./project-files-model";

const PAGE_LIMIT = 24;

const s = stylex.create({
  group: {
    display: "grid",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "16px 30px minmax(0, 1fr) 60px 24px",
    alignItems: "start",
    columnGap: "6px",
    paddingBlock: "6px",
    paddingInline: "8px 6px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    ":hover": { backgroundColor: tokens.colorHover },
  },
  rowOpen: {
    borderBottomWidth: 0,
    paddingBottom: 0,
  },
  disclosureCell: {
    display: "inline-grid",
    placeItems: "center",
    height: "30px",
  },
  disclosure: {
    width: "16px",
    height: "20px",
    display: "inline-grid",
    placeItems: "center",
    padding: 0,
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHoverStrong,
    },
    color: tokens.colorSubtle,
    cursor: "pointer",
  },
  chevron: { transitionProperty: "transform", transitionDuration: "120ms" },
  chevronOpen: { transform: "rotate(90deg)" },
  thumbBtn: {
    width: "30px",
    height: "30px",
    padding: 0,
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorMuted,
    display: "inline-grid",
    placeItems: "center",
    overflow: "hidden",
    cursor: "pointer",
  },
  thumbImage: { width: "100%", height: "100%", objectFit: "cover" },
  copy: {
    minWidth: 0,
    display: "grid",
    gap: "3px",
    paddingTop: "1px",
  },
  mainBtn: {
    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
    outlineOffset: "2px",
    justifySelf: "start",
    maxWidth: "100%",
  },
  name: {
    display: "block",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    lineHeight: "18px",
    color: tokens.colorTextEmphasis,
  },
  stepLinkRow: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  miniArrow: {
    flexShrink: 0,
    display: "inline-flex",
    color: tokens.colorBorderStrong,
  },
  stepBtn: {
    minWidth: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: {
      default: tokens.colorMuted,
      ":hover": tokens.colorTextEmphasis,
    },
    font: "inherit",
    fontSize: tokens.fontSizeXs,
    cursor: "pointer",
    textAlign: "start",
  },
  stepName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  stateNote: {
    flexShrink: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  stateNoteFailed: {
    color: tokens.colorDanger,
    fontWeight: 500,
  },
  stateNoteWorking: {
    color: tokens.colorInfo,
    fontWeight: 500,
  },
  moreSteps: {
    flexShrink: 0,
    paddingBlock: "1px",
    paddingInline: "5px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: tokens.colorSurfaceSunken,
      ":hover": tokens.colorHoverStrong,
    },
    color: tokens.colorMuted,
    font: "inherit",
    fontSize: "10px",
    fontWeight: 600,
    fontVariantNumeric: "tabular-nums",
    cursor: "pointer",
  },
  stepMenuItem: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
  },
  sizeCell: {
    display: "grid",
    justifyItems: "end",
    gap: "1px",
    paddingTop: "2px",
    textAlign: "end",
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  sizePrimary: {
    fontFamily: tokens.fontMono,
    fontSize: "11px",
    lineHeight: "16px",
    color: tokens.colorMuted,
  },
  sizeSecondary: {
    fontSize: "10px",
    lineHeight: "14px",
    color: tokens.colorSubtle,
  },
  menuCell: {
    display: "flex",
    justifyContent: "flex-end",
  },
  /* Expanded list pages hanging off the stack's rail (thumb center is x=45,
   * child trunk sits at +10.5 inside ChildRailGutter → 34.5px indent). */
  pages: {
    display: "grid",
    paddingInlineStart: "34.5px",
    paddingBottom: "4px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  pageRow: {
    display: "grid",
    gridTemplateColumns: "20px 22px minmax(0, 1fr) 60px 24px",
    alignItems: "center",
    columnGap: "6px",
    minHeight: "28px",
    paddingInlineEnd: "6px",
    ":hover": { backgroundColor: tokens.colorHover },
  },
  pageThumb: {
    width: "22px",
    height: "22px",
    display: "inline-grid",
    placeItems: "center",
    overflow: "hidden",
    borderRadius: "4px",
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorSubtle,
  },
  pageName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorText,
  },
  pageSize: {
    textAlign: "end",
    fontFamily: tokens.fontMono,
    fontSize: "10px",
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
  showMoreRow: {
    display: "grid",
    gridTemplateColumns: "20px minmax(0, 1fr)",
    alignItems: "center",
    columnGap: "6px",
    minHeight: "24px",
  },
  showMoreBtn: {
    justifySelf: "start",
    paddingBlock: "2px",
    paddingInline: "4px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorMuted,
    font: "inherit",
    fontSize: tokens.fontSizeXs,
    cursor: "pointer",
  },
});

export const FILE_MARKS: Record<FileChipState, StepChip> = {
  processed: "upToDate",
  outOfDate: "outOfDate",
  notProcessed: "notRun",
  working: "working",
  failed: "failed",
  loading: "loading",
};

/** 14px flow arrow sharing the spine's stroke language. */
function MiniFlowArrow() {
  return (
    <span aria-hidden="true" {...stylex.props(s.miniArrow)}>
      <svg width={14} height={10} viewBox="0 0 14 10" fill="none">
        <path
          d="M 1 5 H 12 M 9 2 L 12.5 5 L 9 8"
          stroke="currentColor"
          strokeWidth="1.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </span>
  );
}

/** The Library item behind a single-file row, when the Library holds it. */
function singleItem(
  entry: FileEntry,
  itemsById: ReadonlyMap<string, PlacedLibraryItem>,
): PlacedLibraryItem | null {
  if (entry.kind !== "file") return null;
  return itemsById.get(entry.artifactIds[0] ?? "") ?? null;
}

function PageThumb({
  item,
  workspaceId,
}: {
  readonly item: PlacedLibraryItem | undefined;
  readonly workspaceId: string;
}) {
  const [failed, setFailed] = React.useState(false);
  const url = item
    ? artifactContentUrl(workspaceId, item.artifact.content_url)
    : null;
  const showImage =
    item !== undefined &&
    url !== null &&
    !failed &&
    isBrowserRenderableImage(item);
  return (
    <span aria-hidden="true" {...stylex.props(s.pageThumb)}>
      {showImage ? (
        /* eslint-disable-next-line @next/next/no-img-element -- artifact bytes have no predictable size for the image optimizer */
        <img
          src={url}
          alt=""
          loading="lazy"
          decoding="async"
          draggable={false}
          onError={() => setFailed(true)}
          {...stylex.props(s.thumbImage)}
        />
      ) : (
        <FileIcon size={11} />
      )}
    </span>
  );
}

export function shouldShowStateNote(chip: FileChip): boolean {
  return (
    chip.state === "failed" ||
    chip.state === "working" ||
    chip.state === "outOfDate" ||
    chip.state === "notProcessed"
  );
}

/**
 * One file or expandable file stack in *In this project*:
 * `[disclosure][thumb][name + → ● Step][size][⋯]`.
 */
export function FileRow({
  entry,
  workspaceId,
  itemsById,
  canEdit,
  onShow,
  onShowStep,
  onPlace,
  onUseInStep,
  onRename,
}: {
  readonly entry: FileEntry;
  readonly workspaceId: string;
  readonly itemsById: ReadonlyMap<string, PlacedLibraryItem>;
  readonly canEdit: boolean;
  readonly onShow: () => void;
  readonly onShowStep: (nodeId: string) => void;
  readonly onPlace: (item: PlacedLibraryItem) => void;
  readonly onUseInStep: (items: readonly PlacedLibraryItem[]) => void;
  readonly onRename: (item: PlacedLibraryItem) => void;
}) {
  const item = singleItem(entry, itemsById);
  const contentUrl = item
    ? artifactContentUrl(workspaceId, item.artifact.content_url)
    : null;
  const [imageFailed, setImageFailed] = React.useState(false);
  const [expanded, setExpanded] = React.useState(false);
  const [showAllPages, setShowAllPages] = React.useState(false);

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

  const canExpand = entry.kind === "list" && entry.pages.length > 0;
  const [primaryChip, ...otherChips] = entry.chips;
  const visiblePages: readonly FileStackPage[] = showAllPages
    ? entry.pages
    : entry.pages.slice(0, PAGE_LIMIT);
  const hiddenCount = entry.pages.length - visiblePages.length;

  return (
    <div data-file-row={entry.key} {...stylex.props(s.group)}>
      <div {...stylex.props(s.row, expanded && canExpand ? s.rowOpen : null)}>
        <span {...stylex.props(s.disclosureCell)}>
          {canExpand ? (
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={t("files.stack.toggle", { name: entry.name })}
              onClick={() =>
                setExpanded((value) => {
                  if (value) setShowAllPages(false);
                  return !value;
                })
              }
              {...stylex.props(s.disclosure)}
            >
              <ChevronRight
                size={12}
                aria-hidden="true"
                {...stylex.props(s.chevron, expanded ? s.chevronOpen : null)}
              />
            </button>
          ) : null}
        </span>

        <button
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          onClick={onShow}
          {...stylex.props(s.thumbBtn)}
        >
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
            <Layers size={14} />
          ) : (
            <FileIcon size={14} />
          )}
        </button>

        <span {...stylex.props(s.copy)}>
          <button
            type="button"
            data-file-row-main=""
            onClick={onShow}
            {...stylex.props(s.mainBtn)}
          >
            <span {...stylex.props(s.name)}>{entry.name}</span>
          </button>

          {primaryChip ? (
            <span
              data-file-chip={primaryChip.state}
              {...stylex.props(s.stepLinkRow)}
            >
              <MiniFlowArrow />
              <button
                type="button"
                onClick={() => onShowStep(primaryChip.nodeId)}
                {...stylex.props(s.stepBtn)}
              >
                <FlowMark state={FILE_MARKS[primaryChip.state]} />
                <span {...stylex.props(s.stepName)}>{primaryChip.step}</span>
              </button>
              {shouldShowStateNote(primaryChip) ? (
                <span
                  {...stylex.props(
                    s.stateNote,
                    primaryChip.state === "failed"
                      ? s.stateNoteFailed
                      : primaryChip.state === "working"
                        ? s.stateNoteWorking
                        : null,
                  )}
                >
                  {primaryChip.label}
                </span>
              ) : null}
              {otherChips.length > 0 ? (
                <Menu>
                  <MenuTrigger
                    render={
                      <button
                        type="button"
                        aria-label={t("files.stepMenu", { file: entry.name })}
                        {...stylex.props(s.moreSteps)}
                      />
                    }
                  >
                    {`+${otherChips.length}`}
                  </MenuTrigger>
                  <MenuContent align="start">
                    {entry.chips.map((chip) => (
                      <MenuItem
                        key={chip.nodeId}
                        onClick={() => onShowStep(chip.nodeId)}
                      >
                        <span {...stylex.props(s.stepMenuItem)}>
                          <FlowMark state={FILE_MARKS[chip.state]} />
                          <span>{chip.step}</span>
                          {shouldShowStateNote(chip) ? (
                            <span {...stylex.props(s.stateNote)}>
                              {chip.label}
                            </span>
                          ) : null}
                        </span>
                      </MenuItem>
                    ))}
                  </MenuContent>
                </Menu>
              ) : null}
            </span>
          ) : null}
        </span>

        <span {...stylex.props(s.sizeCell)}>
          {entry.sizeLabel ? (
            <span {...stylex.props(s.sizePrimary)}>{entry.sizeLabel}</span>
          ) : null}
          {entry.countLabel ? (
            <span {...stylex.props(s.sizeSecondary)}>{entry.countLabel}</span>
          ) : null}
        </span>

        <span {...stylex.props(s.menuCell)}>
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
        </span>
      </div>

      {expanded && canExpand ? (
        <div data-file-stack-pages="" {...stylex.props(s.pages)}>
          {visiblePages.map((page, index) => (
            <div key={`${page.id}:${index}`} {...stylex.props(s.pageRow)}>
              <ChildRailGutter
                last={index === visiblePages.length - 1 && hiddenCount === 0}
              />
              <PageThumb
                item={itemsById.get(page.id)}
                workspaceId={workspaceId}
              />
              <span title={page.name} {...stylex.props(s.pageName)}>
                {page.name}
              </span>
              <span {...stylex.props(s.pageSize)}>{page.sizeLabel ?? ""}</span>
              <span />
            </div>
          ))}
          {hiddenCount > 0 ? (
            <div {...stylex.props(s.showMoreRow)}>
              <ChildRailGutter last />
              <button
                type="button"
                onClick={() => setShowAllPages(true)}
                {...stylex.props(s.showMoreBtn)}
              >
                {t("files.stack.more", { count: hiddenCount })}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
