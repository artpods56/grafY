"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight } from "lucide-react";

import type { PlacedLibraryItem } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { FileRow } from "./FileRow";
import {
  sectionIsEmpty,
  type FileEntry,
  type FileUse,
  type FilesSection,
} from "./project-files-model";

const s = stylex.create({
  list: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "grid",
    alignContent: "start",
    gap: "2px",
    paddingInline: tokens.space2,
    paddingBottom: tokens.space4,
  },
  group: {
    margin: 0,
    paddingTop: tokens.space3,
    paddingBottom: tokens.space1,
    paddingInline: "8px",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorMuted,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  graphToggle: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    width: "100%",
    marginTop: tokens.space2,
    paddingBlock: "6px",
    paddingInline: "6px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorTextEmphasis,
    font: "inherit",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    textAlign: "start",
    cursor: "pointer",
  },
  chevron: { transitionProperty: "transform", transitionDuration: "120ms" },
  chevronOpen: { transform: "rotate(90deg)" },
});

/** The ↑/↓ keys move between the rows' own buttons. */
function moveFocus(list: HTMLElement | null, delta: number): boolean {
  if (!list) return false;
  const rows = Array.from(
    list.querySelectorAll<HTMLElement>("[data-file-row-main]"),
  );
  const at = rows.findIndex((row) => row === document.activeElement);
  if (at < 0) return false;
  rows[Math.min(rows.length - 1, Math.max(0, at + delta))]?.focus();
  return true;
}

export interface ProjectFilesListProps {
  readonly sections: readonly FilesSection[];
  readonly workspaceId: string;
  readonly itemsById: ReadonlyMap<string, PlacedLibraryItem>;
  readonly canEdit: boolean;
  readonly onShowUse: (use: FileUse) => void;
  readonly onPlace: (item: PlacedLibraryItem) => void;
  readonly onUseInStep: (
    items: readonly PlacedLibraryItem[],
    cardId: string | null,
  ) => void;
  readonly onRename: (item: PlacedLibraryItem) => void;
}

/**
 * Files › In this project (§9.1): the open Graph's lists, single files and
 * the files on the canvas no step reads yet; the other Graphs below as
 * sections that open on a click.
 */
export function ProjectFilesList(props: ProjectFilesListProps) {
  const { sections } = props;
  const listRef = React.useRef<HTMLDivElement>(null);
  const [openGraphs, setOpenGraphs] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  return (
    <div
      ref={listRef}
      role="group"
      aria-label={t("files.list.label")}
      {...stylex.props(s.list)}
      onKeyDown={(event) => {
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        if (moveFocus(listRef.current, event.key === "ArrowDown" ? 1 : -1))
          event.preventDefault();
      }}
    >
      {sections.map((section) => {
        if (sectionIsEmpty(section)) return null;
        if (section.open)
          return (
            <SectionRows key={section.graphId} section={section} {...props} />
          );
        const expanded = openGraphs.has(section.graphId);
        return (
          <React.Fragment key={section.graphId}>
            <button
              type="button"
              aria-expanded={expanded}
              aria-label={t("files.section.toggle", {
                graph: section.graphName,
              })}
              data-files-graph={section.graphId}
              onClick={() =>
                setOpenGraphs((current) => {
                  const next = new Set(current);
                  if (next.has(section.graphId)) next.delete(section.graphId);
                  else next.add(section.graphId);
                  return next;
                })
              }
              {...stylex.props(s.graphToggle)}
            >
              <ChevronRight
                size={13}
                aria-hidden="true"
                {...stylex.props(s.chevron, expanded ? s.chevronOpen : null)}
              />
              {section.graphName}
            </button>
            {expanded ? <SectionRows section={section} {...props} /> : null}
          </React.Fragment>
        );
      })}
    </div>
  );
}

function SectionRows({
  section,
  workspaceId,
  itemsById,
  canEdit,
  onShowUse,
  onPlace,
  onUseInStep,
  onRename,
}: ProjectFilesListProps & { readonly section: FilesSection }) {
  const row = (entry: FileEntry) => (
    <FileRow
      key={entry.key}
      entry={entry}
      workspaceId={workspaceId}
      itemsById={itemsById}
      canEdit={canEdit}
      onShow={() =>
        onShowUse({
          graphId: entry.graphId,
          cardId: entry.cardId,
          nodeId: entry.cardId ? null : (entry.chips[0]?.nodeId ?? null),
        })
      }
      onPlace={onPlace}
      onUseInStep={(items) => onUseInStep(items, entry.cardId)}
      onRename={onRename}
    />
  );
  return (
    <>
      {section.lists.map(row)}
      {section.files.map(row)}
      {section.unused.length > 0 ? (
        <>
          <h3 {...stylex.props(s.group)}>{t("files.section.unused")}</h3>
          {section.unused.map(row)}
        </>
      ) : null}
    </>
  );
}
