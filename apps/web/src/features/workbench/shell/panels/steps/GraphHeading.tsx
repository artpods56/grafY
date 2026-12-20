"use client";

import * as stylex from "@stylexjs/stylex";
import {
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
import type { GraphDialog, graphSelection } from "./graph-outline";

const s = stylex.create({
  heading: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    marginBlock: tokens.space1,
    marginInlineEnd: tokens.space2,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceMuted,
  },
  active: { backgroundColor: tokens.colorAccentSoft },
  main: {
    flex: "1 1 0%",
    minWidth: 0,
    justifyContent: "flex-start",
    paddingInline: tokens.space2,
    fontWeight: 600,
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
  },
});

export function GraphHeading({
  graph,
  controls,
  selection,
  canEdit,
  canStart,
  openDialog,
}: {
  readonly graph: CanvasGraphGroup;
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
  return (
    <div {...stylex.props(s.heading, active && s.active)}>
      <Button
        variant="ghost"
        size="sm"
        aria-label={label}
        title={label}
        aria-current={active || undefined}
        onClick={focus}
        xstyle={[s.main, phoneTouch.on]}
      >
        <Icon size={14} aria-hidden="true" {...stylex.props(s.icon)} />
        <span {...stylex.props(s.title)}>{graph.title}</span>
      </Button>
      {hidden || isolated ? (
        <span {...stylex.props(s.status)}>
          {hidden ? t("steps.graph.hidden") : t("steps.graph.isolated")}
        </span>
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
                disabled={!controls.canRun || graph.nodeIds.length === 0}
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
