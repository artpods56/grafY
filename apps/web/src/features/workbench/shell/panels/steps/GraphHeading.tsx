"use client";

import type { ReactNode } from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronDown,
  ChevronRight,
  ChevronsDownUp,
  ChevronsUpDown,
  Eye,
  EyeOff,
  Focus,
  Frame,
  Group,
  MoreHorizontal,
  Pencil,
  Play,
  Repeat2,
  Scan,
  Shapes,
  Ungroup,
  Waypoints,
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
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { ConfirmDialog } from "../../dialogs/ConfirmDialog";
import { RenameDialog } from "../../dialogs/RenameDialog";
import { usePanelSheet } from "../panel-sheet";

import type { CanvasGraphGroup, CanvasGraphsControls } from "./canvas-graphs";
import type { GraphDialog, GraphLayout, graphSelection } from "./graph-outline";

const s = stylex.create({
  heading: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    marginBlock: "2px",
    marginInlineEnd: tokens.space2,
    borderRadius: tokens.radiusSm,
  },
  current: {
    backgroundColor: tokens.colorSurfaceMuted,
  },
  active: { backgroundColor: tokens.colorAccentSoft },
  main: {
    flex: "1 1 0%",
    minWidth: 0,
    justifyContent: "flex-start",
    paddingInline: tokens.space1,
    fontWeight: 600,
  },
  visual: {
    height: "auto",
    paddingBlock: tokens.space2,
    gap: tokens.space2,
  },
  stack: {
    minWidth: 0,
    display: "grid",
    gap: tokens.space1,
    textAlign: "start",
    lineHeight: 1.3,
  },
  title: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  icon: { flexShrink: 0 },
  status: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    flexShrink: 0,
    fontWeight: 400,
    fontVariantNumeric: "tabular-nums",
  },
  overflow: {
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  staleDot: {
    flexShrink: 0,
    width: "6px",
    height: "6px",
    borderRadius: "50%",
    backgroundColor: tokens.colorWarning,
  },
  titleRow: {
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
  },
  spacer: { width: "22px", flexShrink: 0 },
});

export function GraphHeading({
  graph,
  layout,
  count,
  outOfDate = false,
  preview,
  current,
  disclosure,
  controls,
  selection,
  canEdit,
  canStart,
  openDialog,
}: {
  readonly graph: CanvasGraphGroup;
  readonly layout: GraphLayout;
  readonly count: number;
  readonly outOfDate?: boolean;
  readonly preview?: ReactNode;
  readonly current: boolean;
  readonly disclosure?: {
    readonly expanded: boolean;
    readonly onToggle: () => void;
  };
  readonly controls: CanvasGraphsControls;
  readonly selection: ReturnType<typeof graphSelection>;
  readonly canEdit: boolean;
  readonly canStart: boolean;
  readonly openDialog: (dialog: GraphDialog) => void;
}) {
  const sheet = usePanelSheet();
  const focus = () => {
    sheet.lowerToHalf();
    controls.onFocus(graph);
  };
  const named = graph.kind === "named";
  const loose = graph.kind === "loose";
  const active = controls.activeId === graph.id;
  const hidden = controls.hiddenIds.has(graph.id);
  const collapsed = controls.collapsedIds.has(graph.id);
  const isolated = controls.isolatedId === graph.id;
  const { canAdd, canRemove, moving } = selection.forGraph(graph.id);
  const Icon = named ? Frame : loose ? Shapes : Waypoints;
  const label = loose
    ? t("steps.graph.selectLoose")
    : t("steps.graph.focusNamed", { name: graph.title });
  const state = hidden
    ? t("steps.graph.hidden")
    : isolated
      ? t("steps.graph.isolated")
      : collapsed
        ? t("steps.graph.collapsed")
        : null;
  const visual = layout === "visual";
  const summary = t("steps.count", { count });
  const detail = state ? `${summary} · ${state}` : summary;
  const Chevron = disclosure?.expanded ? ChevronDown : ChevronRight;
  return (
    <div {...stylex.props(s.heading, current && s.current, active && s.active)}>
      {disclosure ? (
        <IconButton
          size="xs"
          label={t(
            disclosure.expanded
              ? "steps.graph.hideSteps"
              : "steps.graph.showSteps",
            { name: graph.title },
          )}
          aria-expanded={disclosure.expanded}
          xstyle={phoneTouch.square}
          onClick={disclosure.onToggle}
        >
          <Chevron size={14} aria-hidden="true" />
        </IconButton>
      ) : layout !== "navigator" ? (
        <span {...stylex.props(s.spacer)} />
      ) : null}
      <Button
        variant="ghost"
        size="sm"
        aria-label={visual ? `${label} · ${detail}` : label}
        title={label}
        aria-current={active || undefined}
        data-graph-row={graph.id}
        onClick={focus}
        xstyle={[s.main, visual && s.visual, phoneTouch.on]}
      >
        {layout === "navigator" ? (
          <Icon size={14} aria-hidden="true" {...stylex.props(s.icon)} />
        ) : (
          preview
        )}
        <span {...stylex.props(s.stack)}>
          <span {...stylex.props(s.titleRow)}>
            <span {...stylex.props(s.title)}>{graph.title}</span>
            {outOfDate ? (
              <span
                role="img"
                aria-label={t("steps.graph.outOfDate")}
                title={t("steps.graph.outOfDate")}
                data-graph-stale=""
                {...stylex.props(s.staleDot)}
              />
            ) : null}
          </span>
          {visual ? (
            <span {...stylex.props(s.status, s.overflow)}> {detail}</span>
          ) : null}
        </span>
      </Button>
      {!visual && (state || layout === "navigator" || !disclosure?.expanded) ? (
        <span {...stylex.props(s.status)}>{state ?? summary}</span>
      ) : null}
      {!loose && canStart && layout !== "navigator" ? (
        <IconButton
          size="xs"
          data-graph-run={graph.id}
          label={t("run.button.graph", { name: graph.title })}
          disabled={!controls.canRun(graph)}
          xstyle={phoneTouch.square}
          onClick={() => controls.onRun(graph)}
        >
          <Play size={12} aria-hidden="true" />
        </IconButton>
      ) : null}
      {!loose ? (
        <Menu>
          <MenuTrigger
            render={
              <IconButton
                size="xs"
                label={t("graph.row.actions", { name: graph.title })}
                xstyle={phoneTouch.square}
              />
            }
          >
            <MoreHorizontal size={14} aria-hidden="true" />
          </MenuTrigger>
          <MenuContent align="end">
            <MenuItem icon={<Focus size={14} />} onClick={focus}>
              {t("steps.graph.focus")}
            </MenuItem>
            {named ? (
              <MenuItem
                icon={
                  collapsed ? (
                    <ChevronsUpDown size={14} />
                  ) : (
                    <ChevronsDownUp size={14} />
                  )
                }
                onClick={() => controls.onToggleCollapsed(graph)}
              >
                {collapsed
                  ? t("steps.graph.expand")
                  : t("steps.graph.collapse")}
              </MenuItem>
            ) : null}
            {canStart ? (
              <MenuItem
                icon={<Play size={14} />}
                disabled={!controls.canRun(graph)}
                onClick={() => controls.onRun(graph)}
              >
                {t("steps.graph.run")}
              </MenuItem>
            ) : null}
            <MenuItem
              icon={hidden ? <Eye size={14} /> : <EyeOff size={14} />}
              onClick={() => controls.onToggleHidden(graph)}
            >
              {hidden ? t("steps.graph.show") : t("steps.graph.hide")}
            </MenuItem>
            <MenuItem
              icon={<Scan size={14} />}
              onClick={() => controls.onToggleIsolate(graph)}
            >
              {isolated ? t("steps.graph.exit") : t("steps.graph.isolate")}
            </MenuItem>
            {canEdit ? (
              <>
                <MenuSeparator />
                <MenuItem
                  icon={<Pencil size={14} />}
                  onClick={() =>
                    openDialog({ kind: "name", graphId: graph.id })
                  }
                >
                  {named ? t("graph.rename") : t("steps.graph.name")}
                </MenuItem>
                {named && canAdd ? (
                  <MenuItem
                    icon={<Group size={14} />}
                    onClick={() => controls.onChangeMembers(graph, "add")}
                  >
                    {moving ? t("steps.graph.move") : t("steps.graph.add")}
                  </MenuItem>
                ) : null}
                {named && canRemove ? (
                  <MenuItem
                    icon={<Ungroup size={14} />}
                    onClick={() => controls.onChangeMembers(graph, "remove")}
                  >
                    {t("steps.graph.remove")}
                  </MenuItem>
                ) : null}
                {named && controls.onReuseAsStep ? (
                  <MenuItem
                    icon={<Repeat2 size={14} />}
                    disabled={graph.nodeIds.length === 0}
                    onClick={() => controls.onReuseAsStep?.(graph)}
                  >
                    {t("steps.graph.reuse")}
                  </MenuItem>
                ) : null}
                {named ? (
                  <MenuItem
                    icon={<Ungroup size={14} />}
                    onClick={() =>
                      openDialog({ kind: "dissolve", graphId: graph.id })
                    }
                  >
                    {t("steps.graph.dissolve")}
                  </MenuItem>
                ) : null}
              </>
            ) : null}
          </MenuContent>
        </Menu>
      ) : null}
    </div>
  );
}

export function GraphDialogs({
  controls,
  dialog,
  canNameSelection,
  onClose,
}: {
  readonly controls: CanvasGraphsControls;
  readonly dialog: GraphDialog | null;
  readonly canNameSelection: boolean;
  readonly onClose: () => void;
}) {
  if (!dialog) return null;
  const graph =
    dialog.kind === "selection"
      ? null
      : controls.groups.find((group) => group.id === dialog.graphId);
  if (!graph && (dialog.kind !== "selection" || !canNameSelection)) return null;
  const onOpenChange = (open: boolean) => {
    if (!open) onClose();
  };
  if (dialog.kind === "dissolve" && graph?.kind === "named") {
    return (
      <ConfirmDialog
        open
        title={t("steps.graph.dissolveTitle", { name: graph.title })}
        message={t("steps.graph.dissolveBody")}
        confirmLabel={t("steps.graph.dissolveConfirm")}
        onConfirm={() => controls.onDissolve(graph)}
        onOpenChange={onOpenChange}
      />
    );
  }
  const rename = graph?.kind === "named";
  return (
    <RenameDialog
      open
      title={rename ? t("graph.rename.title") : t("steps.graph.nameTitle")}
      label={t("graph.name.label")}
      initialName={rename ? graph.title : ""}
      submitLabel={rename ? t("app.dialog.rename") : t("steps.graph.nameTitle")}
      maxLength={200}
      onRename={(name) => {
        if (graph) controls.onRename(graph, name);
        else controls.onNameSelection(name);
      }}
      onOpenChange={onOpenChange}
    />
  );
}
