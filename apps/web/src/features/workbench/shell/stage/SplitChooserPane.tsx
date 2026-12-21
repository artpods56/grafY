"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight, GitBranch, Play, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import type { RelatedLineageArtifact } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { MatchedGraphTool } from "../../artifacts/presentation/selection-tools";

import { LineageFlowGraph } from "./LineageFlowGraph";
import type { PaneSourceOption } from "./pane-source-options";
import { PaneSourceMarkIcon } from "./PaneSourcePicker";
import {
  browseItemCount,
  browseStartsCollapsed,
  buildSplitChooserSections,
  moveSplitChooserHighlight,
  splitChooserEntries,
  splitChooserEntryId,
  type SplitChooserEntry,
} from "./split-chooser-model";
import {
  buildStageFlowGraph,
  flowNodeIdForSource,
  layoutStageFlowGraph,
  stageFlowOpenPanes,
  type StageFlowGraphData,
} from "./stage-flow-model";
import type { PaneSource, StagePane } from "./stage-types";

/** What the chooser's flow graph is drawn from: the open Graph and Stage. */
export interface SplitChooserFlowGraph extends StageFlowGraphData {
  /** Every pane of the open Stage, in reading order. */
  readonly stagePanes?: Readonly<Record<string, StagePane>>;
}

type ChooserView = "graph" | "list";

const NO_PANES: Readonly<Record<string, StagePane>> = {};

export interface SplitChooserPaneProps {
  readonly originTitle: string | null;
  readonly originSource: PaneSource | null;
  readonly originArtifactId: string | null;
  readonly options: readonly PaneSourceOption[];
  readonly openSources: readonly PaneSource[];
  readonly artifactIdForOption: (option: PaneSourceOption) => string | null;
  readonly relatedArtifacts: readonly RelatedLineageArtifact[];
  readonly relatedLoading: boolean;
  readonly matchingTools: readonly MatchedGraphTool[];
  readonly canStartRun: boolean;
  readonly runningTool: MatchedGraphTool | null;
  readonly toolError: string | null;
  readonly onSelectSource: (source: PaneSource) => void;
  readonly onRunTool: (tool: MatchedGraphTool) => void;
  readonly onCancelTool: () => void;
  readonly onCancel: () => void;
  /**
   * The Graph and Stage to draw as a flow. Without it, or with fewer than two
   * nodes to draw, the chooser is the searchable list alone.
   */
  readonly flowGraph?: SplitChooserFlowGraph;
}

const s = stylex.create({
  scroller: {
    height: "100%",
    overflowY: "auto",
    overscrollBehavior: "contain",
  },
  column: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space5,
    width: "100%",
    maxWidth: "780px",
    marginInline: "auto",
    paddingBlock: tokens.space6,
    paddingInline: tokens.space4,
    boxSizing: "border-box",
  },
  intro: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space1,
  },
  heading: {
    textWrap: "balance",
    margin: 0,
    fontSize: tokens.fontSizeLg,
    lineHeight: tokens.lineHeightTight,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
    overflowWrap: "anywhere",
  },
  subtitle: {
    textWrap: "pretty",
    margin: 0,
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorMuted,
  },
  search: {
    position: "relative",
    display: "flex",
    alignItems: "center",
  },
  searchIcon: {
    position: "absolute",
    insetInlineStart: tokens.space3,
    display: "inline-flex",
    color: tokens.colorSubtle,
    pointerEvents: "none",
  },
  searchInput: {
    width: "100%",
    paddingInlineStart: "32px",
  },
  searchRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
  },
  searchGrow: {
    flexGrow: 1,
    minWidth: 0,
  },
  graph: {
    display: "flex",
    flexDirection: "column",
    maxHeight: "360px",
    minHeight: 0,
    padding: tokens.space1,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurfaceMuted,
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: tokens.space1,
  },
  sectionHeading: {
    margin: 0,
    paddingInline: tokens.space2,
    paddingBottom: tokens.space1,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    letterSpacing: "0.02em",
    color: tokens.colorMuted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  list: {
    display: "flex",
    flexDirection: "column",
    gap: "1px",
  },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space3,
    minHeight: "34px",
    paddingBlock: tokens.space1,
    paddingInline: tokens.space2,
    borderRadius: tokens.radiusMd,
    cursor: "pointer",
    color: tokens.colorText,
    userSelect: "none",
  },
  rowActive: {
    backgroundColor: tokens.colorHover,
  },
  rowDisabled: {
    cursor: "default",
    color: tokens.colorTextDisabled,
  },
  rowMark: {
    display: "inline-flex",
    flexShrink: 0,
    width: "16px",
    justifyContent: "center",
  },
  rowText: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  rowLabel: {
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightTight,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowDetail: {
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorMuted,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  trailing: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space2,
    flexShrink: 0,
  },
  badge: {
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  badgeLinked: {
    color: tokens.colorAccent,
  },
  openTag: {
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorSubtle,
  },
  quiet: {
    margin: 0,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space2,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
  status: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space3,
    paddingBlock: tokens.space1,
    paddingInline: tokens.space2,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
  },
  statusText: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  error: {
    margin: 0,
    paddingInline: tokens.space2,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorDanger,
  },
  toggle: {
    justifyContent: "flex-start",
    color: tokens.colorMuted,
  },
  toggleActive: {
    backgroundColor: tokens.colorHover,
  },
  empty: {
    margin: 0,
    paddingBlock: tokens.space4,
    textAlign: "center",
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
  },
});

function isEditable(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * The body of a chooser pane: asks what to open beside the pane that was
 * split. It leads with the artifacts record lineage relates to that pane, then
 * the Graph steps that can run on it, then the whole catalog to search.
 *
 * Focus stays in the search box; arrows move the highlight, Enter opens it,
 * Escape closes the pane. No key pressed here reaches the canvas or the Stage.
 */
export function SplitChooserPane({
  originTitle,
  originSource,
  originArtifactId,
  options,
  openSources,
  artifactIdForOption,
  relatedArtifacts,
  relatedLoading,
  matchingTools,
  canStartRun,
  runningTool,
  toolError,
  onSelectSource,
  onRunTool,
  onCancelTool,
  onCancel,
  flowGraph,
}: SplitChooserPaneProps) {
  const baseId = React.useId();
  const [query, setQuery] = React.useState("");
  const [chosenView, setChosenView] = React.useState<ChooserView | null>(null);
  const [showAllSteps, setShowAllSteps] = React.useState(false);

  const flowPanes = React.useMemo(() => {
    if (!flowGraph) return [];
    return stageFlowOpenPanes(
      Object.values(flowGraph.stagePanes ?? NO_PANES),
      flowGraph,
    );
  }, [flowGraph]);
  const flowLayout = React.useMemo(() => {
    if (!flowGraph) return null;
    return layoutStageFlowGraph(
      buildStageFlowGraph({
        ...flowGraph,
        openPanes: flowPanes,
        activePaneId: null,
        mode: "chooser",
        showAllSteps,
        query,
        originSource,
        originArtifactId,
        relatedArtifacts,
      }),
    );
  }, [
    flowGraph,
    flowPanes,
    originArtifactId,
    originSource,
    query,
    relatedArtifacts,
    showAllSteps,
  ]);
  // Plumbing is judged on the whole graph, so the list ranks the same steps
  // the graph folds away, whether or not they are folded right now.
  const plumbingNodeIds = React.useMemo(() => {
    if (!flowGraph) return null;
    const whole = buildStageFlowGraph({
      ...flowGraph,
      openPanes: flowPanes,
      activePaneId: null,
      mode: "chooser",
      showAllSteps: true,
      originSource,
    });
    const ids = new Set<string>();
    for (const node of whole.nodes) {
      if (node.isPlumbing && node.nodeId) ids.add(node.nodeId);
    }
    return ids;
  }, [flowGraph, flowPanes, originSource]);
  const isPlumbingOption = React.useMemo(() => {
    if (!plumbingNodeIds || plumbingNodeIds.size === 0) return undefined;
    return (option: PaneSourceOption) =>
      option.source.kind === "output" &&
      plumbingNodeIds.has(option.source.nodeId);
  }, [plumbingNodeIds]);
  const graphAvailable =
    flowLayout !== null &&
    flowLayout.nodes.length + flowLayout.collapsedPlumbingCount >= 2;
  const view: ChooserView = graphAvailable ? (chosenView ?? "graph") : "list";
  const queryActive = query.trim() !== "";
  // In the graph the lists are a search's results: they show once a person
  // types, and only the tools list stands below the graph before that.
  const listsShown = view === "list" || queryActive;
  const [browseOpened, setBrowseOpened] = React.useState(false);
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    inputRef.current?.focus({ preventScroll: true });
  }, []);

  const sections = React.useMemo(
    () =>
      buildSplitChooserSections({
        originSource,
        originArtifactId,
        relatedArtifacts,
        options,
        openSources,
        artifactIdForOption,
        matchingTools,
        query,
        isPlumbingOption,
      }),
    [
      artifactIdForOption,
      isPlumbingOption,
      matchingTools,
      openSources,
      options,
      originArtifactId,
      originSource,
      query,
      relatedArtifacts,
    ],
  );
  const browseExpanded =
    browseOpened || !browseStartsCollapsed(sections, query);
  const entries = React.useMemo(() => {
    const all = splitChooserEntries(sections, browseExpanded);
    return listsShown ? all : all.filter((entry) => entry.kind === "tool");
  }, [browseExpanded, listsShown, sections]);
  const toolsBlocked = !canStartRun || runningTool !== null;
  // The first row is highlighted until a person moves, so Enter right after
  // typing opens the best match.
  const foundIndex = entries.findIndex(
    (entry) => splitChooserEntryId(entry) === activeId,
  );
  // An untouched graph highlights nothing, so Enter never runs a tool by
  // accident; once a person types, the best match leads as in the list.
  const activeIndex =
    entries.length === 0
      ? -1
      : listsShown
        ? Math.max(0, foundIndex)
        : foundIndex;
  const activeEntry = activeIndex >= 0 ? entries[activeIndex] : undefined;
  const activeKey = activeEntry ? splitChooserEntryId(activeEntry) : null;
  const domId = React.useCallback(
    (entryId: string) => `${baseId}-${entryId.replace(/[^\w-]/g, "_")}`,
    [baseId],
  );
  const activeDomId = activeKey ? domId(activeKey) : undefined;

  React.useEffect(() => {
    if (!activeDomId) return;
    const element = document.getElementById(activeDomId);
    if (typeof element?.scrollIntoView === "function") {
      element.scrollIntoView({ block: "nearest" });
    }
  }, [activeDomId]);

  const choose = (entry: SplitChooserEntry) => {
    switch (entry.kind) {
      case "related":
      case "browse":
        onSelectSource(entry.item.option.source);
        return;
      case "tool":
        if (!toolsBlocked) onRunTool(entry.item.tool);
        return;
      case "browse-toggle":
        setBrowseOpened(true);
        // The highlight moves onto the first catalog row the toggle revealed.
        setActiveId(null);
        return;
      default: {
        const exhaustive: never = entry;
        return exhaustive;
      }
    }
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onCancel();
      return;
    }
    // A shortcut chord on a button (⌘K) still reaches the workbench; every
    // other key stays inside the chooser.
    if ((event.metaKey || event.ctrlKey) && !isEditable(event.target)) return;
    event.stopPropagation();
    if (event.target !== inputRef.current) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const next = moveSplitChooserHighlight(
        activeIndex,
        event.key === "ArrowDown" ? 1 : -1,
        entries.length,
      );
      const entry = entries[next];
      setActiveId(entry ? splitChooserEntryId(entry) : null);
      return;
    }
    if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      event.preventDefault();
      if (activeEntry) choose(activeEntry);
    }
  };

  const rowProps = (entry: SplitChooserEntry, disabled = false) => {
    const entryId = splitChooserEntryId(entry);
    const active = entryId === activeKey;
    return {
      id: domId(entryId),
      role: "option" as const,
      "aria-selected": active,
      "aria-disabled": disabled || undefined,
      "data-chooser-row": entryId,
      "data-active": active ? "" : undefined,
      onMouseMove: () => {
        if (!active) setActiveId(entryId);
      },
      onMouseDown: (event: React.MouseEvent) => {
        // Keep focus in the search box, so the keyboard picks up where the
        // pointer left off.
        event.preventDefault();
      },
      onClick: () => choose(entry),
      ...stylex.props(
        s.row,
        active && !disabled && s.rowActive,
        disabled && s.rowDisabled,
      ),
    };
  };

  const highlightedNodeId =
    activeEntry?.kind === "related" || activeEntry?.kind === "browse"
      ? flowNodeIdForSource(activeEntry.item.option.source)
      : null;

  const relatedListId = `${baseId}-related`;
  const toolsListId = `${baseId}-tools`;
  const browseListId = `${baseId}-browse`;
  const browseCount = browseItemCount(sections.browse);
  const showRelated =
    listsShown && (relatedLoading || sections.related.length > 0);
  const showTools =
    sections.tools.length > 0 || runningTool !== null || toolError !== null;
  const nothingFound =
    query.trim() !== "" &&
    sections.totalMatchCount === 0 &&
    !(relatedLoading && sections.related.length === 0);
  const controlledLists = [
    showRelated && sections.related.length > 0 ? relatedListId : null,
    sections.tools.length > 0 ? toolsListId : null,
    listsShown && browseExpanded && browseCount > 0 ? browseListId : null,
  ]
    .filter((id) => id !== null)
    .join(" ");
  const flowAvailable =
    graphAvailable || options.some((option) => option.source.kind === "flow");
  const flowAlreadyOpen = openSources.some((source) => source.kind === "flow");
  const relatedHeading = originTitle
    ? t("stage.chooser.relatedTo", { title: originTitle })
    : t("stage.chooser.related");

  return (
    <div
      data-split-chooser=""
      {...stylex.props(s.scroller)}
      onKeyDown={onKeyDown}
    >
      <div {...stylex.props(s.column)}>
        <div {...stylex.props(s.intro)}>
          <h2 {...stylex.props(s.heading)}>
            {originTitle
              ? t("stage.chooser.beside", { title: originTitle })
              : t("stage.chooser.heading")}
          </h2>
          <p {...stylex.props(s.subtitle)}>
            {originArtifactId !== null
              ? t("stage.chooser.link")
              : t("stage.chooser.hint")}
          </p>
        </div>

        <div {...stylex.props(s.searchRow)}>
          <div {...stylex.props(s.search, s.searchGrow)}>
            <span aria-hidden="true" {...stylex.props(s.searchIcon)}>
              <Search size={14} />
            </span>
            <TextInput
              ref={inputRef}
              type="search"
              role="combobox"
              aria-label={t("stage.chooser.search")}
              aria-expanded="true"
              aria-autocomplete="list"
              aria-controls={controlledLists || undefined}
              aria-activedescendant={activeDomId}
              placeholder={t("stage.chooser.placeholder")}
              autoComplete="off"
              spellCheck={false}
              value={query}
              data-split-chooser-search=""
              xstyle={s.searchInput}
              onChange={(event) => {
                setQuery(event.target.value);
                setActiveId(null);
              }}
            />
          </div>
          {flowAvailable ? (
            <Button
              size="sm"
              variant="secondary"
              data-chooser-open-flow=""
              title={
                flowAlreadyOpen
                  ? t("stage.chooser.alreadyOpen")
                  : t("stage.chooser.openFlow")
              }
              onClick={() => onSelectSource({ kind: "flow" })}
            >
              <GitBranch size={13} aria-hidden="true" />
              {t("stage.chooser.flow")}
            </Button>
          ) : null}
          {graphAvailable ? (
            <SegmentedControl<ChooserView>
              aria-label={t("stage.chooser.showAs")}
              size="sm"
              value={view}
              onValueChange={(next) => {
                setChosenView(next);
                setActiveId(null);
                inputRef.current?.focus({ preventScroll: true });
              }}
              options={[
                { value: "graph", label: t("stage.chooser.graph") },
                { value: "list", label: t("stage.chooser.list") },
              ]}
            />
          ) : null}
        </div>

        {view === "graph" && flowLayout ? (
          <div data-chooser-graph="" {...stylex.props(s.graph)}>
            <LineageFlowGraph
              layout={flowLayout}
              mode="chooser"
              query={query}
              showAllSteps={showAllSteps}
              onToggleShowAllSteps={() => setShowAllSteps((shown) => !shown)}
              highlightedNodeId={highlightedNodeId}
              ariaLabel={
                originTitle
                  ? t("stage.chooser.around", { title: originTitle })
                  : t("stage.chooser.flow")
              }
              onSelectSource={(next) => onSelectSource(next)}
            />
          </div>
        ) : null}

        {showRelated ? (
          <section
            aria-labelledby={`${relatedListId}-heading`}
            data-chooser-section="related"
            {...stylex.props(s.section)}
          >
            <h3
              id={`${relatedListId}-heading`}
              {...stylex.props(s.sectionHeading)}
            >
              {relatedHeading}
            </h3>
            {relatedLoading && sections.related.length === 0 ? (
              <p role="status" {...stylex.props(s.quiet)}>
                {t("stage.chooser.finding")}
              </p>
            ) : (
              <div
                id={relatedListId}
                role="listbox"
                aria-labelledby={`${relatedListId}-heading`}
                {...stylex.props(s.list)}
              >
                {sections.related.map((item) => (
                  <div key={item.id} {...rowProps({ kind: "related", item })}>
                    <span {...stylex.props(s.rowMark)}>
                      <PaneSourceMarkIcon mark={item.option.mark} />
                    </span>
                    <span {...stylex.props(s.rowText)}>
                      <span {...stylex.props(s.rowLabel)}>
                        {item.option.label}
                      </span>
                      {item.option.detail ? (
                        <span {...stylex.props(s.rowDetail)}>
                          {item.option.detail}
                        </span>
                      ) : null}
                    </span>
                    <span {...stylex.props(s.trailing)}>
                      {item.alreadyOpen ? (
                        <span {...stylex.props(s.openTag)}>
                          {t("stage.chooser.open")}
                        </span>
                      ) : null}
                      <span
                        data-relation-linked={
                          item.hasRecordLineage ? "" : undefined
                        }
                        {...stylex.props(
                          s.badge,
                          item.hasRecordLineage && s.badgeLinked,
                        )}
                      >
                        {item.relationLabel}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            )}
          </section>
        ) : null}

        {showTools ? (
          <section
            aria-labelledby={`${toolsListId}-heading`}
            data-chooser-section="tools"
            {...stylex.props(s.section)}
          >
            <h3
              id={`${toolsListId}-heading`}
              {...stylex.props(s.sectionHeading)}
            >
              {originTitle
                ? t("stage.chooser.run", { title: originTitle })
                : t("stage.chooser.tools")}
            </h3>
            {runningTool ? (
              <div
                role="status"
                data-chooser-running=""
                {...stylex.props(s.status)}
              >
                <span {...stylex.props(s.statusText)}>
                  {t("stage.chooser.running", { title: runningTool.title })}
                </span>
                <Button size="xs" variant="ghost" onClick={onCancelTool}>
                  {t("run.stop")}
                </Button>
              </div>
            ) : null}
            {toolError ? (
              <p role="alert" data-chooser-error="" {...stylex.props(s.error)}>
                {toolError}
              </p>
            ) : null}
            {sections.tools.length > 0 ? (
              <div
                id={toolsListId}
                role="listbox"
                aria-labelledby={`${toolsListId}-heading`}
                {...stylex.props(s.list)}
              >
                {sections.tools.map((item) => (
                  <div
                    key={item.id}
                    title={canStartRun ? undefined : t("stage.chooser.blocked")}
                    {...rowProps({ kind: "tool", item }, toolsBlocked)}
                  >
                    <span aria-hidden="true" {...stylex.props(s.rowMark)}>
                      <Play size={13} />
                    </span>
                    <span {...stylex.props(s.rowText)}>
                      <span {...stylex.props(s.rowLabel)}>{item.title}</span>
                      {item.hint ? (
                        <span {...stylex.props(s.rowDetail)}>{item.hint}</span>
                      ) : null}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </section>
        ) : null}

        {listsShown && browseCount > 0 ? (
          <section
            aria-labelledby={`${browseListId}-heading`}
            data-chooser-section="browse"
            {...stylex.props(s.section)}
          >
            {browseExpanded ? (
              <>
                <h3
                  id={`${browseListId}-heading`}
                  {...stylex.props(s.sectionHeading)}
                >
                  {t("stage.chooser.all")}
                </h3>
                <div
                  id={browseListId}
                  role="listbox"
                  aria-labelledby={`${browseListId}-heading`}
                  {...stylex.props(s.section)}
                >
                  {sections.browse.map((group) => (
                    <div
                      key={group.id}
                      role="group"
                      aria-label={group.label}
                      data-chooser-group={group.id}
                      {...stylex.props(s.list)}
                    >
                      <span
                        aria-hidden="true"
                        {...stylex.props(s.sectionHeading)}
                      >
                        {group.label}
                      </span>
                      {group.items.map((item) => (
                        <div
                          key={item.option.id}
                          {...rowProps({ kind: "browse", item })}
                        >
                          <span {...stylex.props(s.rowMark)}>
                            <PaneSourceMarkIcon mark={item.option.mark} />
                          </span>
                          <span {...stylex.props(s.rowText)}>
                            <span {...stylex.props(s.rowLabel)}>
                              {item.option.label}
                            </span>
                            {item.option.detail ? (
                              <span {...stylex.props(s.rowDetail)}>
                                {item.option.detail}
                              </span>
                            ) : null}
                          </span>
                          {item.alreadyOpen ? (
                            <span {...stylex.props(s.trailing, s.openTag)}>
                              {t("stage.chooser.open")}
                            </span>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  ))}
                </div>
              </>
            ) : (
              <Button
                id={domId("browse-toggle")}
                variant="ghost"
                size="sm"
                block
                data-chooser-browse-toggle=""
                data-active={activeKey === "browse-toggle" ? "" : undefined}
                xstyle={[
                  s.toggle,
                  activeKey === "browse-toggle" && s.toggleActive,
                ]}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() =>
                  choose({ kind: "browse-toggle", count: browseCount })
                }
              >
                <span id={`${browseListId}-heading`}>
                  {t("stage.chooser.browse", { count: browseCount })}
                </span>
                <ChevronRight size={13} aria-hidden="true" />
              </Button>
            )}
          </section>
        ) : null}

        {nothingFound ? (
          <p data-chooser-empty="" {...stylex.props(s.empty)}>
            {t("stage.chooser.empty")}
          </p>
        ) : null}
      </div>
    </div>
  );
}
