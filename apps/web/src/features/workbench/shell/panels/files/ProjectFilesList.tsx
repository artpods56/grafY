"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import type { PlacedLibraryItem } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ProjectDataGroup } from "./ProjectDataGroup";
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
    gridTemplateColumns: "minmax(0, 1fr)",
    overscrollBehavior: "contain",
    paddingInline: "6px",
    paddingBottom: tokens.space4,
  },
  group: {
    margin: 0,
    paddingBlock: tokens.space1,
    paddingInline: tokens.space2,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    color: tokens.colorMuted,
  },
  graphHeading: {
    margin: 0,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space2,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
    overflowWrap: "anywhere",
  },
  graphToggle: {
    justifyContent: "flex-start",
    width: "100%",
    paddingInline: tokens.space1,
    color: tokens.colorTextEmphasis,
    fontWeight: 600,
  },
  graphTitle: {
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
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
    minWidth: 0,
    marginInlineStart: "10px",
    paddingInlineStart: "6px",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorDivider,
  },
  chevron: { flexShrink: 0, color: tokens.colorMuted },
  chevronOpen: { transform: "rotate(90deg)" },
});

/** The ↑/↓ keys move between the rows' own buttons. */
function moveFocus(list: HTMLElement | null, delta: number): boolean {
  if (!list) return false;
  const rows = Array.from(
    list.querySelectorAll<HTMLElement>("[data-file-row-main]"),
  ).filter((row) => !row.closest("[hidden]"));
  const at = rows.findIndex((row) => row === document.activeElement);
  if (at < 0) return false;
  rows[Math.min(rows.length - 1, Math.max(0, at + delta))]?.focus();
  return true;
}

export interface ProjectFilesListProps {
  readonly filtering?: boolean;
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

/** A stack can share its source files with other rows. */
function sourceCount(section: FilesSection): number {
  const ids = new Set<string>();
  for (const entry of [...section.lists, ...section.files, ...section.unused]) {
    for (const id of entry.artifactIds) ids.add(id);
  }
  return ids.size;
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
        if (section.open || props.filtering) {
          return (
            <React.Fragment key={section.graphId}>
              {(multiGraph || !section.open) && section.graphName ? (
                <div {...stylex.props(s.graphHeading)}>{section.graphName}</div>
              ) : null}
              <SectionRows section={section} {...props} />
            </React.Fragment>
          );
        }
        const expanded = openGraphs.has(section.graphId);
        return (
          <React.Fragment key={section.graphId}>
            <Button
              variant="ghost"
              size="sm"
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
              xstyle={[s.graphToggle, phoneTouch.on]}
            >
              <ChevronRight
                size={13}
                aria-hidden="true"
                {...stylex.props(s.chevron, expanded ? s.chevronOpen : null)}
              />
              <span title={section.graphName} {...stylex.props(s.graphTitle)}>
                {section.graphName}
              </span>
              <span {...stylex.props(s.graphCount)}>
                {sourceCount(section) + section.results.length}
              </span>
            </Button>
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
  filtering = false,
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
      key={entry.matchingPages ? `matches:${entry.key}` : entry.key}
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
        filtering={filtering}
        onShowUse={onShowUse}
        onNameResult={canEdit && section.open ? onNameResult : undefined}
      />
      {hasUsed || hasUnused ? (
        <ProjectDataGroup
          kind="sources"
          count={sourceCount(section)}
          filtering={filtering}
        >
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
        </ProjectDataGroup>
      ) : null}
    </>
  );
}
