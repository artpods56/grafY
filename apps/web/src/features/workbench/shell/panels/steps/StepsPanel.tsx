"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowLeft,
  ChevronRight,
  Copy,
  Layers,
  MoreHorizontal,
  Pencil,
  Play,
  Plus,
  Trash2,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { formatList, t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  graphCallerLabel,
  graphDeleteCallers,
} from "../../../authoring/project-graphs";
import { useItemsOf } from "../../../cell-canvas/use-node-progress";
import { ConfirmDialog } from "../../dialogs/ConfirmDialog";
import type { GraphMenuModel } from "../../project-bar/use-graph-menu";
import { ColumnHeader } from "../flow/ColumnHeader";
import { FlowMark } from "../flow/FlowMark";
import { PanelFooter } from "../flow/PanelFooter";
import { EMPTY_SPINE_LANE } from "../flow/RailGutter";
import {
  PanelHeader,
  PanelHeaderTab,
  PanelHeaderTabs,
  PanelHeaderTitle,
} from "../panel-header";
import type { PanelContext } from "../panel-module";
import { PanelMessage } from "../PanelMessage";
import { usePanelSheet } from "../panel-sheet";

import { AttentionIndex } from "./AttentionIndex";
import { GraphDialogs } from "./GraphHeading";
import { GraphList } from "./GraphList";
import { GraphTools, useStoredGraphLayout } from "./GraphTools";
import {
  graphOutline,
  graphPanelReducer,
  graphSelection,
  initialGraphPanel,
} from "./graph-outline";
import { StepRow } from "./StepRow";
import {
  filterRows,
  withStepItems,
  type AttentionItem,
  type StepRowModel,
  type StepsFilter,
} from "./steps-model";

const AUTO_EXPAND_LIMIT = 5;

const s = stylex.create({
  root: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    color: tokens.colorText,
  },
  content: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    overflowY: "auto",
  },
  list: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  standalone: { overflowY: "auto" },
  outline: { minHeight: "48px" },
  navigator: { containerType: "size", minHeight: "97px" },
  railList: {
    display: "grid",
    alignContent: "start",
    gap: 0,
    paddingInlineStart: tokens.space2,
  },
  empty: {
    display: "grid",
    justifyItems: "start",
    gap: tokens.space2,
    padding: tokens.space4,
  },
  emptyActions: { display: "flex", gap: tokens.space2 },
  footerCount: {
    color: tokens.colorText,
    fontWeight: 500,
  },
  footerWarn: {
    color: tokens.colorWarning,
    fontWeight: 500,
  },
  footerDanger: {
    color: tokens.colorDanger,
    fontWeight: 500,
  },
  footerLink: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    paddingBlock: "1px",
    paddingInline: "4px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: {
      default: tokens.colorMuted,
      ":hover": tokens.colorTextEmphasis,
    },
    font: "inherit",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    cursor: "pointer",
  },
  projectGraphs: {
    display: "grid",
    gap: "2px",
    padding: tokens.space2,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  projectGraphsTitle: {
    paddingInline: tokens.space1,
    paddingBlock: tokens.space1,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
  },
  graphRow: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    borderRadius: tokens.radiusSm,
  },
  graphRowActive: {
    backgroundColor: tokens.colorAccentSoft,
  },
  graphButton: {
    flex: "1 1 0%",
    minWidth: 0,
    justifyContent: "flex-start",
    paddingInline: tokens.space1,
  },
  graphName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  graphUse: {
    flexShrink: 0,
    marginInlineStart: "auto",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 400,
  },
  projectGraphsNote: {
    paddingInline: tokens.space1,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  headerSpacer: {
    flex: 1,
  },
});

/** Every Graph of the Project. The caller count only marks those a step calls. */
function ProjectGraphsSection({
  graphMenu,
}: {
  readonly graphMenu: GraphMenuModel;
}) {
  const { graphs, backLabel } = graphMenu;
  if (graphs.length <= 1 && !graphMenu.canEdit) return null;
  return (
    <div
      data-project-graphs=""
      role="group"
      aria-label={t("graph.list")}
      {...stylex.props(s.projectGraphs)}
    >
      <div {...stylex.props(s.projectGraphsTitle)}>{t("graph.list")}</div>
      {backLabel !== null ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!graphMenu.canSwitch}
          xstyle={[s.graphButton, phoneTouch.on]}
          onClick={graphMenu.back}
        >
          <ArrowLeft size={13} aria-hidden="true" />
          <span {...stylex.props(s.graphName)}>{backLabel}</span>
        </Button>
      ) : null}
      {graphs.map((graph) => {
        const current = graph.id === graphMenu.openGraph?.id;
        const callers = graphDeleteCallers(
          { graphs, nodes: graphMenu.nodes },
          graph.id,
        );
        return (
          <div
            key={graph.id}
            {...stylex.props(s.graphRow, current && s.graphRowActive)}
          >
            <Button
              size="sm"
              variant="ghost"
              data-project-graph={graph.id}
              aria-current={current ? "true" : undefined}
              disabled={!graphMenu.canSwitch && !current}
              title={graph.name}
              xstyle={[s.graphButton, phoneTouch.on]}
              onClick={() => graphMenu.switchTo(graph.id)}
            >
              <Layers size={13} aria-hidden="true" />
              <span {...stylex.props(s.graphName)}>{graph.name}</span>
              {callers.length > 0 ? (
                <span
                  data-graph-used-in={callers.length}
                  title={t("graph.usedBy", {
                    callers: formatList(callers.map(graphCallerLabel)),
                  })}
                  {...stylex.props(s.graphUse)}
                >
                  {t("graph.usedIn", { count: callers.length })}
                </span>
              ) : null}
            </Button>
            {graphMenu.canEdit ? (
              <Menu>
                <MenuTrigger
                  render={
                    <IconButton
                      size="xs"
                      label={t("graph.row.actions", { name: graph.name })}
                      xstyle={phoneTouch.square}
                    />
                  }
                >
                  <MoreHorizontal size={14} aria-hidden="true" />
                </MenuTrigger>
                <MenuContent align="end">
                  <MenuItem
                    icon={<Pencil size={13} />}
                    onClick={() => graphMenu.requestRename(graph.id)}
                  >
                    {t("graph.rename")}
                  </MenuItem>
                  <MenuItem
                    icon={<Copy size={13} />}
                    onClick={() => graphMenu.duplicate(graph.id)}
                  >
                    {t("graph.duplicate")}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    icon={<Trash2 size={13} />}
                    danger
                    disabled={!graphMenu.canDelete}
                    onClick={() => graphMenu.requestDelete(graph.id)}
                  >
                    {t("graph.delete")}
                  </MenuItem>
                </MenuContent>
              </Menu>
            ) : null}
          </div>
        );
      })}
      {graphMenu.blockedReason !== null && graphs.length > 1 ? (
        <div {...stylex.props(s.projectGraphsNote)}>
          {graphMenu.blockedReason}
        </div>
      ) : null}
      {graphMenu.canEdit ? (
        <Button
          size="sm"
          variant="ghost"
          disabled={!graphMenu.canSwitch}
          xstyle={[s.graphButton, phoneTouch.on]}
          onClick={graphMenu.add}
        >
          <Plus size={13} aria-hidden="true" />
          <span {...stylex.props(s.graphName)}>{t("graph.add")}</span>
        </Button>
      ) : null}
    </div>
  );
}

/** Arrow keys stay in the current level of the outline. */
function moveFocus(list: HTMLElement | null, delta: number): boolean {
  if (!list) return false;
  const selector = document.activeElement?.hasAttribute("data-graph-row")
    ? "[data-graph-row]"
    : "[data-step-row]";
  const rows = Array.from(list.querySelectorAll<HTMLElement>(selector));
  const at = rows.findIndex((row) => row === document.activeElement);
  if (at < 0) return false;
  const next = rows[Math.min(rows.length - 1, Math.max(0, at + delta))];
  next?.focus();
  return true;
}

/** Graphs and their outputs share the same actions in each layout. */
export function StepsPanel(panel: PanelContext) {
  const itemsOf = useItemsOf();
  const steps = React.useMemo(() => {
    const base = panel.steps;
    if (!itemsOf || !base) return base;
    return {
      ...base,
      model: { ...base.model, rows: withStepItems(base.model.rows, itemsOf) },
    };
  }, [itemsOf, panel.steps]);
  const sheet = usePanelSheet();
  const [state, dispatch] = React.useReducer(
    graphPanelReducer,
    initialGraphPanel,
  );
  const preference = useStoredGraphLayout();
  const { query, dialog, filter } = state;
  const layout = state.layout ?? preference;
  const setFilter = (filter: StepsFilter) =>
    dispatch({ kind: "filter", filter });
  const [toggledOutputs, setToggledOutputs] = React.useState<
    ReadonlySet<string>
  >(() => new Set());
  const [removing, setRemoving] = React.useState<{
    readonly nodeId: string;
    readonly itemIndex: number;
    readonly title: string;
    readonly body: string;
  } | null>(null);
  const listRef = React.useRef<HTMLDivElement>(null);

  if (!steps || (panel.projectId === null && !steps.graphs)) {
    return <PanelMessage>{t("steps.draft")}</PanelMessage>;
  }
  const { model, graphs } = steps;
  const selection = graphSelection(
    graphs?.groups ?? [],
    graphs?.selectedIds ?? [],
  );

  const show = (nodeId: string) => {
    sheet.lowerToHalf();
    steps.onShowStep(nodeId);
  };

  const canNameSelection = steps.canEdit && selection.canName;
  if (model.rows.length === 0 && !graphs?.groups.length && !canNameSelection) {
    return (
      <div {...stylex.props(s.root)}>
        <div {...stylex.props(s.empty)}>
          <PanelMessage>{t("steps.empty")}</PanelMessage>
          {steps.canEdit ? (
            <span {...stylex.props(s.emptyActions)}>
              <Button
                variant="secondary"
                size="sm"
                xstyle={phoneTouch.on}
                onClick={steps.onAddStep}
              >
                {t("canvas.addStep")}
              </Button>
              <Button
                variant="secondary"
                size="sm"
                xstyle={phoneTouch.on}
                onClick={steps.onAddFiles}
              >
                {t("canvas.addFiles")}
              </Button>
            </span>
          ) : null}
        </div>
        {steps.graphMenu ? (
          <ProjectGraphsSection graphMenu={steps.graphMenu} />
        ) : null}
      </div>
    );
  }

  const sections = graphs
    ? graphOutline(graphs.groups, model, filter, query)
    : null;
  const ungrouped = graphs ? [] : filterRows(model.rows, filter);
  const matches =
    sections && query.trim()
      ? new Set(
          sections.flatMap((section) => section.rows.map((row) => row.id)),
        )
      : null;
  const attention = matches
    ? model.attention.filter((item) => matches.has(item.nodeId))
    : model.attention;
  const hasFilterable =
    model.attention.length > 0 ||
    model.counts.outOfDate > 0 ||
    filter !== "all";
  const defaultExpanded = model.rows.length <= AUTO_EXPAND_LIMIT;
  const workingRows = model.rows.filter((row) => row.chip === "working");
  const workingRow = workingRows.length === 1 ? workingRows[0] : null;

  const toggleOutputs = (nodeId: string) => {
    setToggledOutputs((current) => {
      const next = new Set(current);
      if (next.has(nodeId)) next.delete(nodeId);
      else next.add(nodeId);
      return next;
    });
  };

  const askRemove = (item: AttentionItem) => {
    if (item.removeItemIndex === null) return;
    const words = steps.removeConfirm(item.nodeId, item.removeItemIndex);
    if (!words) return;
    setRemoving({
      nodeId: item.nodeId,
      itemIndex: item.removeItemIndex,
      ...words,
    });
  };

  const renderRows = (rows: readonly StepRowModel[]) =>
    rows.map((row, index) => {
      const outputsExpanded = toggledOutputs.has(row.id)
        ? !defaultExpanded
        : defaultExpanded;
      return (
        <StepRow
          key={row.id}
          row={row}
          spine={filter === "all" ? row.spine : EMPTY_SPINE_LANE}
          outputsExpanded={outputsExpanded}
          onToggleOutputs={() => toggleOutputs(row.id)}
          isLast={index === rows.length - 1}
          panel={panel}
          steps={steps}
          onShow={() => show(row.id)}
        />
      );
    });

  return (
    <div
      {...stylex.props(s.root)}
      data-graph-layout={graphs ? layout : undefined}
    >
      {graphs ? (
        <GraphTools
          layout={layout}
          onLayout={(layout) => dispatch({ kind: "layout", layout })}
          filter={filter}
          onFilter={setFilter}
          query={query}
          onQuery={(query) => dispatch({ kind: "search", query })}
          model={model}
          onNameSelection={
            canNameSelection ? () => dispatch({ kind: "selection" }) : undefined
          }
          onRunOutOfDate={steps.canStart ? steps.onRunOutOfDate : undefined}
          canRunAll={steps.canRunAll}
        />
      ) : (
        <PanelHeader>
          {hasFilterable ? (
            <PanelHeaderTabs label={t("steps.filter.label")}>
              <PanelHeaderTab
                selected={filter === "all"}
                onSelect={() => setFilter("all")}
                label={t("steps.filter.all")}
                count={model.counts.steps}
              />
              {model.attention.length > 0 || filter === "attention" ? (
                <PanelHeaderTab
                  selected={filter === "attention"}
                  onSelect={() => setFilter("attention")}
                  label={t("steps.filter.attention")}
                  count={model.attention.length}
                />
              ) : null}
              {model.counts.outOfDate > 0 || filter === "outOfDate" ? (
                <PanelHeaderTab
                  selected={filter === "outOfDate"}
                  onSelect={() => setFilter("outOfDate")}
                  label={t("steps.filter.outOfDate")}
                  count={model.counts.outOfDate}
                />
              ) : null}
            </PanelHeaderTabs>
          ) : (
            <PanelHeaderTitle>{model.summary}</PanelHeaderTitle>
          )}
          {model.counts.outOfDate + model.counts.failed > 0 &&
          steps.canStart &&
          steps.onRunOutOfDate ? (
            <>
              <span {...stylex.props(s.headerSpacer)} />
              <Button
                variant="secondary"
                size="xs"
                data-run-stale=""
                title={t("steps.graph.runStaleTitle")}
                disabled={!steps.canRunAll}
                xstyle={phoneTouch.on}
                onClick={steps.onRunOutOfDate}
              >
                <Play size={11} aria-hidden="true" />
                {t("steps.graph.runStale", {
                  count: model.counts.outOfDate + model.counts.failed,
                })}
              </Button>
            </>
          ) : null}
        </PanelHeader>
      )}
      <div {...stylex.props(s.content)}>
        {attention.length > 0 && filter !== "outOfDate" ? (
          <AttentionIndex
            items={attention}
            steps={steps}
            onShow={show}
            onRemove={askRemove}
          />
        ) : null}
        <div
          ref={listRef}
          role="group"
          aria-label={graphs ? t("steps.graph.list") : t("steps.list")}
          {...stylex.props(
            s.list,
            !graphs
              ? s.standalone
              : layout === "navigator"
                ? s.navigator
                : s.outline,
          )}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            if (moveFocus(listRef.current, event.key === "ArrowDown" ? 1 : -1))
              event.preventDefault();
          }}
        >
          {graphs && sections ? (
            <GraphList
              sections={sections}
              controls={graphs}
              steps={steps}
              selection={selection}
              layout={layout}
              state={state}
              onDialog={dispatch}
              onToggle={(graphId) => dispatch({ kind: "toggle", graphId })}
              onShow={show}
              renderRows={renderRows}
            />
          ) : (
            <>
              <ColumnHeader
                left={t("steps.col.step")}
                right={t("steps.col.status")}
              />
              <div {...stylex.props(s.railList)}>
                {ungrouped.length > 0 ? (
                  renderRows(ungrouped)
                ) : (
                  <PanelMessage>{t("steps.filter.none")}</PanelMessage>
                )}
              </div>
            </>
          )}
        </div>
        {steps.graphMenu ? (
          <ProjectGraphsSection graphMenu={steps.graphMenu} />
        ) : null}
      </div>

      <PanelFooter
        dataAttr="data-steps-footer"
        left={
          workingRows.length > 0 ? (
            <>
              <FlowMark state="working" />
              <span>
                {workingRow
                  ? t("steps.footer.working", { step: workingRow.title })
                  : t("steps.footer.workingCount", {
                      count: workingRows.length,
                    })}
              </span>
            </>
          ) : (
            <>
              <span {...stylex.props(s.footerCount)}>
                {t("steps.count", { count: model.counts.steps })}
              </span>
              {model.counts.failed > 0 ? (
                <span {...stylex.props(s.footerDanger)}>
                  {t("steps.failedCount", { count: model.counts.failed })}
                </span>
              ) : model.counts.outOfDate > 0 ? (
                <span {...stylex.props(s.footerWarn)}>
                  {t("steps.outOfDateCount", {
                    count: model.counts.outOfDate,
                  })}
                </span>
              ) : null}
            </>
          )
        }
        right={
          workingRow?.progress ? (
            <span>{workingRow.progress}</span>
          ) : (
            <button
              type="button"
              onClick={steps.onShowRuns}
              {...stylex.props(s.footerLink)}
            >
              <ChevronRight size={12} aria-hidden="true" />
              <span>{t("steps.footer.runs")}</span>
            </button>
          )
        }
      />

      {graphs && steps.canEdit ? (
        <GraphDialogs
          controls={graphs}
          dialog={dialog}
          canNameSelection={canNameSelection}
          onClose={() => dispatch({ kind: "close" })}
        />
      ) : null}
      <ConfirmDialog
        open={removing !== null}
        title={removing?.title ?? ""}
        message={removing?.body ?? ""}
        confirmLabel={t("steps.remove.confirm")}
        cancelLabel={t("steps.remove.cancel")}
        danger
        onConfirm={() => {
          if (removing)
            steps.onRemoveFromList(removing.nodeId, removing.itemIndex);
          setRemoving(null);
        }}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
      />
    </div>
  );
}
