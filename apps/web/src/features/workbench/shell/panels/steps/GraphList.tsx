"use client";

import { useLayoutEffect, useRef, type ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import { Play, Scan, Server } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { StepsPanelContext } from "../panel-module";
import { PanelMessage } from "../PanelMessage";

import type { CanvasGraphsControls } from "./canvas-graphs";
import { GraphHeading } from "./GraphHeading";
import { GraphPreview } from "./GraphPreview";
import type {
  GraphDialog,
  GraphLayout,
  GraphOutlineGroup,
  GraphPanelState,
  graphSelection,
} from "./graph-outline";
import type { StepRowModel } from "./steps-model";

const s = stylex.create({
  scroll: {
    overflowY: "auto",
    minHeight: 0,
    paddingInlineStart: tokens.space2,
    paddingBottom: tokens.space2,
  },
  index: {
    maxHeight: {
      default: "42%",
      // Short sheets need room for at least one graph and one step.
      "@container (max-height: 196px)": "clamp(49px, 100% - 48px, 97px)",
    },
    flexShrink: 0,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  group: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
  },
  rows: { paddingInlineStart: tokens.space2, paddingBottom: tokens.space2 },
  engine: {
    maxWidth: "100%",
    justifyContent: "flex-start",
    color: tokens.colorMuted,
  },
  truncate: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  detail: { flex: 1 },
  detailHeader: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    // Both actions also live in the graph's menu. In a short sheet the
    // duplicate heading would cover the entire scrollable step list.
    display: { default: "flex", "@container (max-height: 196px)": "none" },
    alignItems: "center",
    gap: tokens.space1,
    paddingInlineStart: tokens.space1,
    paddingInlineEnd: tokens.space2,
    paddingBlock: tokens.space1,
    backgroundColor: tokens.colorSurface,
  },
  title: {
    flex: 1,
    margin: 0,
    minWidth: 0,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
  },
});

/** A snap can clip the current graph in either the index or the sheet itself. */
function useCurrentGraphRow(id: string | undefined, position: number) {
  const row = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const item = row.current;
    const index = item?.parentElement;
    if (!item || !index) return;
    const reveal = () =>
      item.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    reveal();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(reveal);
    observer.observe(index);
    return () => observer.disconnect();
  }, [id, position]);
  return row;
}

export function GraphList({
  sections,
  steps,
  controls,
  selection,
  layout,
  state,
  onDialog,
  onToggle,
  onShow,
  renderRows,
}: {
  readonly sections: readonly GraphOutlineGroup[];
  readonly steps: StepsPanelContext;
  readonly controls: CanvasGraphsControls;
  readonly selection: ReturnType<typeof graphSelection>;
  readonly layout: GraphLayout;
  readonly state: GraphPanelState;
  readonly onDialog: (dialog: GraphDialog) => void;
  readonly onToggle: (graphId: string) => void;
  readonly onShow: (nodeId: string) => void;
  readonly renderRows: (rows: readonly StepRowModel[]) => ReactNode;
}) {
  const selected = new Set(controls.selectedIds);
  const navigator = layout === "navigator";
  // A loose selection has no graph breadcrumb but still has a place in the index.
  const current = navigator
    ? (sections.find(({ graph }) => graph.id === controls.activeId) ??
      sections.find(
        ({ graph }) =>
          graph.kind === "loose" &&
          graph.nodeIds.some((id) => selected.has(id)),
      ) ??
      sections[0])
    : null;
  const currentRow = useCurrentGraphRow(
    current?.graph.id,
    current ? sections.indexOf(current) : -1,
  );
  if (!sections.length)
    return <PanelMessage>{t("steps.filter.none")}</PanelMessage>;
  const defaultExpanded =
    layout === "minimal" ||
    state.filter !== "all" ||
    Boolean(state.query.trim());
  const members = ({ rows, engines }: GraphOutlineGroup) => (
    <>
      {engines.map((engine) => (
        <Button
          key={engine.id}
          size="sm"
          variant="ghost"
          data-step-row={engine.id}
          title={engine.title}
          xstyle={[s.engine, phoneTouch.on]}
          onClick={() => onShow(engine.id)}
        >
          <Server size={13} aria-hidden="true" />
          <span {...stylex.props(s.truncate)}>{engine.title}</span>
        </Button>
      ))}
      {renderRows(rows)}
    </>
  );

  const graph = current?.graph;
  const isolated = graph?.id === controls.isolatedId;
  return (
    <>
      <div {...stylex.props(s.scroll, navigator && s.index)}>
        {sections.map((section) => {
          const { graph, rows, engines } = section;
          const count = rows.length + engines.length;
          const expanded = defaultExpanded !== state.toggled.has(graph.id);
          const disclosure =
            !navigator && count > 0
              ? { expanded, onToggle: () => onToggle(graph.id) }
              : undefined;
          return (
            <div
              key={graph.id}
              ref={section === current ? currentRow : undefined}
              data-graph-group={graph.id}
              role="group"
              aria-label={graph.title}
              {...stylex.props(s.group)}
            >
              <GraphHeading
                graph={graph}
                controls={controls}
                selection={selection}
                layout={layout}
                count={count}
                outOfDate={rows.some(
                  (row) =>
                    row.chip === "outOfDate" ||
                    row.chip === "notRun" ||
                    row.chip === "failed",
                )}
                current={section === current}
                disclosure={disclosure}
                preview={
                  layout === "visual" ? (
                    <GraphPreview
                      section={section}
                      nodes={steps.model.nodes}
                      selected={selected}
                    />
                  ) : null
                }
                canEdit={steps.canEdit}
                canStart={steps.canStart}
                openDialog={onDialog}
              />
              {disclosure?.expanded ? (
                <div {...stylex.props(s.rows)}>{members(section)}</div>
              ) : null}
            </div>
          );
        })}
      </div>
      {current && graph ? (
        <div
          key={graph.id}
          role="group"
          aria-label={t("steps.graph.details", { name: graph.title })}
          {...stylex.props(s.scroll, s.detail)}
        >
          <div {...stylex.props(s.detailHeader)}>
            <h3 title={graph.title} {...stylex.props(s.title, s.truncate)}>
              {graph.title}
            </h3>
            {graph.kind !== "loose" ? (
              <>
                <IconButton
                  size="xs"
                  label={
                    isolated ? t("steps.graph.exit") : t("steps.graph.isolate")
                  }
                  pressed={isolated}
                  xstyle={phoneTouch.square}
                  onClick={() => controls.onToggleIsolate(graph)}
                >
                  <Scan size={14} aria-hidden="true" />
                </IconButton>
                {steps.canStart ? (
                  <IconButton
                    size="xs"
                    label={t("steps.graph.run")}
                    disabled={!controls.canRun || graph.nodeIds.length === 0}
                    xstyle={phoneTouch.square}
                    onClick={() => controls.onRun(graph)}
                  >
                    <Play size={13} aria-hidden="true" />
                  </IconButton>
                ) : null}
              </>
            ) : null}
          </div>
          {current.rows.length || current.engines.length ? (
            members(current)
          ) : (
            <PanelMessage>{t("steps.empty")}</PanelMessage>
          )}
        </div>
      ) : null}
    </>
  );
}
