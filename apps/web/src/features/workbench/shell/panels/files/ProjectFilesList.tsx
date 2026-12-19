"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight } from "lucide-react";

import type { PlacedLibraryItem } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ColumnHeader } from "../flow/ColumnHeader";
import type { FilesPanelContext } from "../panel-module";
import { FileRow } from "./FileRow";
import { ProjectResults } from "./ProjectResults";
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
    gap: 0,
    paddingBottom: tokens.space4,
  },
  group: {
    margin: 0,
    paddingTop: tokens.space3,
    paddingBottom: tokens.space1,
    paddingInline: tokens.space3,
    fontSize: "10px",
    fontWeight: 600,
    color: tokens.colorSubtle,
    textTransform: "uppercase",
    letterSpacing: "0.05em",
  },
  graphHeading: {
    margin: 0,
    paddingTop: tokens.space2,
    paddingBottom: "2px",
    paddingInline: tokens.space3,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  graphToggle: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    width: "100%",
    marginTop: tokens.space2,
    paddingBlock: "6px",
    paddingInline: tokens.space3,
    borderWidth: 0,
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
  graphCount: {
    marginInlineStart: "auto",
    fontSize: tokens.fontSizeXs,
    fontWeight: 400,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
  },
  nestedGraph: {
    display: "grid",
    gap: "2px",
    marginInlineStart: "11px",
    paddingInlineStart: "6px",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorDivider,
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
  readonly onNameResult?: FilesPanelContext["onNameResult"];
}

/** Count distinct sources and named results, as in the Project tab. */
function sectionCount(section: FilesSection): number {
  const ids = new Set<string>();
  for (const entry of [...section.lists, ...section.files, ...section.unused]) {
    for (const id of entry.artifactIds) ids.add(id);
  }
  return ids.size + section.results.length;
}

/** Other definitions keep their data in collapsible sections below the canvas. */
export function ProjectFilesList(props: ProjectFilesListProps) {
  const { sections } = props;
  const listRef = React.useRef<HTMLDivElement>(null);
  const [openGraphs, setOpenGraphs] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const canName = Boolean(props.canEdit && props.onNameResult);
  const visibleSections = sections.filter(
    (section) => !sectionIsEmpty(section, canName),
  );
  const multiGraph = visibleSections.length > 1;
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
      {visibleSections.map((section) => {
        if (section.open) {
          return (
            <React.Fragment key={section.graphId}>
              {multiGraph && section.graphName ? (
                <div {...stylex.props(s.graphHeading)}>{section.graphName}</div>
              ) : null}
              <SectionRows section={section} {...props} />
            </React.Fragment>
          );
        }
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
              <span>{section.graphName}</span>
              <span {...stylex.props(s.graphCount)}>
                {sectionCount(section)}
              </span>
            </button>
            {expanded ? (
              <div {...stylex.props(s.nestedGraph)}>
                <SectionRows section={section} {...props} />
              </div>
            ) : null}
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
  onNameResult,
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
      onShowStep={(nodeId) =>
        onShowUse({
          graphId: entry.graphId,
          cardId: null,
          nodeId,
        })
      }
      onPlace={onPlace}
      onUseInStep={(items) => onUseInStep(items, entry.cardId)}
      onRename={onRename}
    />
  );
  const hasUsed = section.lists.length > 0 || section.files.length > 0;
  const hasUnused = section.unused.length > 0;
  return (
    <>
      <ProjectResults
        section={section}
        onShowUse={onShowUse}
        onNameResult={canEdit && section.open ? onNameResult : undefined}
      />
      {hasUsed || hasUnused ? (
        <ColumnHeader
          left={t("files.section.sources")}
          right={t("files.col.size")}
        />
      ) : null}
      {hasUsed && hasUnused ? (
        <h3 {...stylex.props(s.group)}>{t("files.section.used")}</h3>
      ) : null}
      {section.lists.map(row)}
      {section.files.map(row)}
      {hasUnused ? (
        <>
          <h3 {...stylex.props(s.group)}>{t("files.section.unused")}</h3>
          {section.unused.map(row)}
        </>
      ) : null}
    </>
  );
}
