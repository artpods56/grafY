"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight, Layers, MoreHorizontal } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { type PlacedLibraryItem } from "@/lib/api";
import { artifactContentUrl, artifactDownloadUrl } from "@/lib/api/artifacts";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { triggerArtifactDownload } from "../../../artifacts/artifact-download";
import { FileThumbnail } from "../../../artifacts/side-panel/FileThumbnail";
import { ProjectDataRow, StepStatus } from "./ProjectDataRow";
import { ChildRailGutter } from "../flow/RailGutter";

import type { FileEntry, FileStackPage } from "./project-files-model";

const PAGE_LIMIT = 24;

const s = stylex.create({
  disclosure: {
    width: "32px",
    height: "32px",
    gap: "2px",
    paddingInline: 0,
    color: tokens.colorMuted,
  },
  chevronOpen: { transform: "rotate(90deg)" },
  moreSteps: {
    paddingInline: tokens.space1,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
  },
  stepMenuItem: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
  },
  pages: {
    display: "grid",
    paddingInlineStart: {
      default: "11.5px",
      "@media (max-width: 620px)": "17.5px",
    },
    paddingBottom: tokens.space1,
  },
  pageRow: {
    display: "grid",
    gridTemplateColumns: "20px 22px minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: "6px",
    minHeight: "28px",
    paddingInlineEnd: "36px",
    ":hover": { backgroundColor: tokens.colorHover },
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
    fontSize: tokens.fontSizeXs,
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
    color: tokens.colorMuted,
  },
});

/** The Library item behind a single-file row, when the Library holds it. */
function singleItem(
  entry: FileEntry,
  itemsById: ReadonlyMap<string, PlacedLibraryItem>,
): PlacedLibraryItem | null {
  if (entry.kind !== "file") return null;
  return itemsById.get(entry.artifactIds[0] ?? "") ?? null;
}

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
  const [expanded, setExpanded] = React.useState(Boolean(entry.matchingPages));
  const [showAllPages, setShowAllPages] = React.useState(false);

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
  const pages = entry.matchingPages ?? entry.pages;
  const visiblePages: readonly FileStackPage[] = showAllPages
    ? pages
    : pages.slice(0, PAGE_LIMIT);
  const hiddenCount = pages.length - visiblePages.length;

  return (
    <div data-file-row={entry.key}>
      <ProjectDataRow
        name={entry.name}
        detail={[entry.countLabel, entry.sizeLabel].filter(Boolean).join(" · ")}
        onShow={onShow}
        leading={
          canExpand ? (
            <Button
              variant="ghost"
              size="text"
              aria-expanded={expanded}
              aria-label={t("files.stack.toggle", { name: entry.name })}
              onClick={() => {
                if (expanded) setShowAllPages(false);
                setExpanded(!expanded);
              }}
              xstyle={[s.disclosure, phoneTouch.square]}
            >
              <ChevronRight
                size={12}
                aria-hidden="true"
                {...stylex.props(expanded ? s.chevronOpen : null)}
              />
              <Layers size={15} aria-hidden="true" />
            </Button>
          ) : (
            <IconButton
              label={entry.name}
              tabIndex={-1}
              aria-hidden="true"
              onClick={onShow}
              size="md"
              xstyle={phoneTouch.square}
            >
              <FileThumbnail
                item={item ?? undefined}
                workspaceId={workspaceId}
              />
            </IconButton>
          )
        }
        step={
          primaryChip
            ? {
                relation: "source",
                title: primaryChip.step,
                label: t("files.usedBy", { steps: primaryChip.step }),
                chip: primaryChip,
                onClick: () => onShowStep(primaryChip.nodeId),
                more: otherChips.length ? (
                  <Menu>
                    <MenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="xs"
                          aria-label={t("files.stepMenu", { file: entry.name })}
                          xstyle={[s.moreSteps, phoneTouch.square]}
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
                            <span>{chip.step}</span>
                            <StepStatus step={chip} />
                          </span>
                        </MenuItem>
                      ))}
                    </MenuContent>
                  </Menu>
                ) : null,
              }
            : undefined
        }
        menu={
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
        }
      />

      {expanded && canExpand ? (
        <div data-file-stack-pages="" {...stylex.props(s.pages)}>
          {visiblePages.map((page, index) => (
            <div key={`${page.id}:${index}`} {...stylex.props(s.pageRow)}>
              <ChildRailGutter
                last={index === visiblePages.length - 1 && hiddenCount === 0}
              />
              <FileThumbnail
                small
                item={itemsById.get(page.id)}
                workspaceId={workspaceId}
              />
              <span title={page.name} {...stylex.props(s.pageName)}>
                {page.name}
              </span>
              <span {...stylex.props(s.pageSize)}>{page.sizeLabel ?? ""}</span>
            </div>
          ))}
          {hiddenCount > 0 ? (
            <div {...stylex.props(s.showMoreRow)}>
              <ChildRailGutter last />
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setShowAllPages(true)}
                xstyle={[s.showMoreBtn, phoneTouch.on]}
              >
                {t("files.stack.more", { count: hiddenCount })}
              </Button>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
