"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronRight, CircleAlert, Frame, Server } from "lucide-react";

import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ConfirmDialog } from "../../dialogs/ConfirmDialog";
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

import { GraphDialogs, GraphHeading } from "./GraphHeading";
import {
  graphOutline,
  graphPanelReducer,
  graphSelection,
} from "./graph-outline";
import { StepRow } from "./StepRow";
import {
  filterRows,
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
  body: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    display: "flex",
    flexDirection: "column",
    paddingBottom: tokens.space4,
  },
  attentionWrap: {
    display: "grid",
    gap: tokens.space1,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  group: {
    margin: 0,
    paddingBottom: "2px",
    paddingInline: "6px",
    fontSize: "10px",
    fontWeight: 600,
    color: tokens.colorMuted,
    textTransform: "uppercase",
    letterSpacing: "0.05em",
  },
  attention: {
    display: "grid",
    gridTemplateColumns: "auto 1fr",
    gap: tokens.space2,
    padding: "8px 10px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorDangerHover,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
  },
  attentionIcon: { color: tokens.colorDanger, paddingTop: "2px" },
  attentionCopy: { minWidth: 0, display: "grid", gap: tokens.space1 },
  note: { fontSize: tokens.fontSizeXs, color: tokens.colorMuted },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.space1,
    marginTop: "2px",
  },
  railList: {
    display: "grid",
    alignContent: "start",
    gap: 0,
    paddingInlineStart: tokens.space2,
  },
  tools: {
    display: "grid",
    gap: tokens.space1,
    padding: tokens.space2,
  },
  graph: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
  },
  engine: {
    justifyContent: "flex-start",
    color: tokens.colorMuted,
  },
  engineTitle: {
    overflow: "hidden",
    textOverflow: "ellipsis",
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
});

/** The rows' own buttons, for ↑/↓ between them. */
function moveFocus(list: HTMLElement | null, delta: number): boolean {
  if (!list) return false;
  const rows = Array.from(
    list.querySelectorAll<HTMLElement>("[data-step-row]"),
  );
  const at = rows.findIndex((row) => row === document.activeElement);
  if (at < 0) return false;
  const next = rows[Math.min(rows.length - 1, Math.max(0, at + delta))];
  next?.focus();
  return true;
}

/**
 * The Graphs panel: one live DAG spine per group in topological order,
 * Needs attention above it, collapsible step outputs hanging off the spine,
 * and a quiet status footer linked to Runs.
 */
export function StepsPanel(panel: PanelContext) {
  const steps = panel.steps;
  const sheet = usePanelSheet();
  const [{ query, dialog }, dispatch] = React.useReducer(graphPanelReducer, {
    query: "",
    dialog: null,
  });
  const [filter, setFilter] = React.useState<StepsFilter>("all");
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
    );
  }

  const sections = graphs
    ? graphOutline(graphs.groups, model, filter, query)
    : null;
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
  const workingRow = model.rows.find((row) => row.chip === "working") ?? null;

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

  const groups =
    graphs && sections
      ? sections.map(({ graph, rows, engines }) => (
          <div
            key={graph.id}
            data-graph-group={graph.id}
            role="group"
            aria-label={graph.title}
            {...stylex.props(s.graph)}
          >
            <GraphHeading
              graph={graph}
              controls={graphs}
              selection={selection}
              canEdit={steps.canEdit}
              canStart={steps.canStart}
              openDialog={dispatch}
            />
            {engines.map((engine) => (
              <Button
                key={engine.id}
                size="sm"
                variant="ghost"
                data-step-row={engine.id}
                title={engine.title}
                xstyle={[s.engine, phoneTouch.on]}
                onClick={() => show(engine.id)}
              >
                <Server size={13} aria-hidden="true" />
                <span {...stylex.props(s.engineTitle)}>{engine.title}</span>
              </Button>
            ))}
            {renderRows(rows)}
          </div>
        ))
      : renderRows(filterRows(model.rows, filter));

  return (
    <div {...stylex.props(s.root)}>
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
      </PanelHeader>

      {graphs ? (
        <div {...stylex.props(s.tools)}>
          <TextInput
            type="search"
            aria-label={t("steps.graph.search")}
            placeholder={t("steps.graph.search")}
            xstyle={phoneTouch.on}
            value={query}
            onChange={(event) =>
              dispatch({ kind: "search", query: event.currentTarget.value })
            }
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape")
                dispatch({ kind: "search", query: "" });
            }}
          />
          {canNameSelection ? (
            <Button
              variant="secondary"
              size="sm"
              xstyle={phoneTouch.on}
              onClick={() => dispatch({ kind: "selection" })}
            >
              <Frame size={14} aria-hidden="true" />
              {t("steps.graph.nameSelection")}
            </Button>
          ) : null}
        </div>
      ) : null}
      <div {...stylex.props(s.body)}>
        {attention.length > 0 && filter !== "outOfDate" ? (
          <div {...stylex.props(s.attentionWrap)}>
            <h3 {...stylex.props(s.group)}>{t("steps.attention")}</h3>
            {attention.map((item) => (
              <div
                key={item.key}
                data-attention-row={item.nodeId}
                {...stylex.props(s.attention)}
              >
                <CircleAlert
                  size={14}
                  aria-hidden="true"
                  {...stylex.props(s.attentionIcon)}
                />
                <span {...stylex.props(s.attentionCopy)}>
                  <span>{item.sentence}</span>
                  {item.note ? (
                    <span {...stylex.props(s.note)}>{item.note}</span>
                  ) : null}
                  <span {...stylex.props(s.actions)}>
                    {item.action &&
                    item.actionLabel &&
                    item.action !== "step.show" &&
                    (item.action !== "run.retryFailed" || steps.canStart) ? (
                      <Button
                        variant="secondary"
                        size="xs"
                        xstyle={phoneTouch.on}
                        onClick={() => steps.onAttention(item)}
                      >
                        {item.actionLabel}
                      </Button>
                    ) : null}
                    {item.action === "run.retryFailed" &&
                    steps.onReviewOutput ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        xstyle={phoneTouch.on}
                        onClick={() =>
                          steps.onReviewOutput?.(item.nodeId, null, {
                            failed: true,
                          })
                        }
                      >
                        {t("failure.action.reviewFailed")}
                      </Button>
                    ) : null}
                    {item.removeItemIndex !== null && steps.canEdit ? (
                      <Button
                        variant="ghost"
                        size="xs"
                        xstyle={phoneTouch.on}
                        onClick={() => askRemove(item)}
                      >
                        {t("steps.action.removeFromList")}
                      </Button>
                    ) : null}
                    <Button
                      variant="ghost"
                      size="xs"
                      xstyle={phoneTouch.on}
                      onClick={() => show(item.nodeId)}
                    >
                      {item.action === "step.show" && item.actionLabel
                        ? item.actionLabel
                        : t("failure.action.showStep")}
                    </Button>
                  </span>
                </span>
              </div>
            ))}
          </div>
        ) : null}

        <ColumnHeader
          left={t("steps.col.step")}
          right={t("steps.col.status")}
        />

        <div
          ref={listRef}
          role="group"
          aria-label={graphs ? t("steps.graph.list") : t("steps.list")}
          {...stylex.props(s.railList)}
          onKeyDown={(event) => {
            if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
            if (moveFocus(listRef.current, event.key === "ArrowDown" ? 1 : -1))
              event.preventDefault();
          }}
        >
          {groups.length === 0 ? (
            <PanelMessage>{t("steps.filter.none")}</PanelMessage>
          ) : (
            groups
          )}
        </div>
      </div>

      <PanelFooter
        dataAttr="data-steps-footer"
        left={
          workingRow ? (
            <>
              <FlowMark state="working" />
              <span>
                {t("steps.footer.working", { step: workingRow.title })}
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
