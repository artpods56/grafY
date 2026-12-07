"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Copy,
  CornerDownRight,
  CornerUpLeft,
  Pencil,
  Plus,
  Trash2,
} from "lucide-react";

import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuRow,
  MenuRowActions,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import { ConfirmDialog } from "../dialogs/ConfirmDialog";
import { RenameDialog } from "../dialogs/RenameDialog";

import { CrumbChevron } from "./CrumbChevron";
import { projectBarStyles as s } from "./project-bar.styles";
import type { GraphMenuModel } from "./use-graph-menu";

/**
 * `› Graph` in the project bar (§4 F3): the Graphs of this Project as a radio
 * list, each with Rename / Duplicate / Delete behind its ⋯, the way back out
 * of a call and the trail, Add graph, and "Open called graph" with one call step selected. Alt+G opens it.
 */
export function GraphMenu({ menu }: { menu: GraphMenuModel }) {
  const { dialog } = menu;
  const name = menu.openGraph?.name ?? t("graph.main");
  return (
    <>
      <Menu open={menu.open} onOpenChange={menu.setOpen}>
        <MenuTrigger
          aria-label={menu.triggerLabel}
          {...stylex.props(s.trigger, s.touch)}
        >
          <CrumbChevron open={menu.open} />
          <span {...stylex.props(s.truncate)}>{name}</span>
        </MenuTrigger>
        <MenuContent aria-label={t("graph.list")}>
          {menu.backLabel !== null ? (
            <>
              <MenuItem
                icon={<CornerUpLeft size={13} />}
                disabled={!menu.canSwitch}
                onClick={menu.back}
              >
                {menu.backLabel}
              </MenuItem>
              {menu.trailText !== null ? (
                <div {...stylex.props(s.menuNote)}>{menu.trailText}</div>
              ) : null}
              <MenuSeparator />
            </>
          ) : null}
          <MenuRadioGroup
            value={menu.openGraph?.id ?? null}
            onValueChange={(value: unknown) => {
              if (typeof value === "string") menu.switchTo(value);
            }}
          >
            {menu.graphs.map((graph) => (
              <MenuRow key={graph.id}>
                <MenuRadioItem
                  value={graph.id}
                  disabled={!menu.canSwitch && graph.id !== menu.openGraph?.id}
                  xstyle={s.rowItem}
                >
                  {graph.name}
                </MenuRadioItem>
                <MenuRowActions
                  label={t("graph.row.actions", { name: graph.name })}
                >
                  <MenuItem
                    icon={<Pencil size={13} />}
                    disabled={!menu.canEdit}
                    onClick={() => menu.requestRename(graph.id)}
                  >
                    {t("graph.rename")}
                  </MenuItem>
                  <MenuItem
                    icon={<Copy size={13} />}
                    disabled={!menu.canEdit}
                    onClick={() => menu.duplicate(graph.id)}
                  >
                    {t("graph.duplicate")}
                  </MenuItem>
                  <MenuSeparator />
                  <MenuItem
                    icon={<Trash2 size={13} />}
                    danger
                    disabled={!menu.canEdit}
                    onClick={() => menu.requestDelete(graph.id)}
                  >
                    {t("graph.delete")}
                  </MenuItem>
                </MenuRowActions>
              </MenuRow>
            ))}
          </MenuRadioGroup>
          {menu.blockedReason !== null && menu.graphs.length > 1 ? (
            <div {...stylex.props(s.menuNote)}>{menu.blockedReason}</div>
          ) : null}
          <MenuSeparator />
          <MenuItem
            icon={<Plus size={13} />}
            disabled={!menu.canEdit}
            onClick={menu.add}
          >
            {t("graph.add")}
          </MenuItem>
          {menu.openCallLabel !== null ? (
            <>
              <MenuSeparator />
              <MenuItem
                icon={<CornerDownRight size={13} />}
                disabled={!menu.canSwitch}
                onClick={menu.openSelectedCall}
              >
                {menu.openCallLabel}
              </MenuItem>
            </>
          ) : null}
        </MenuContent>
      </Menu>

      <RenameDialog
        open={dialog?.kind === "rename"}
        title={t("graph.rename.title")}
        label={t("graph.name.label")}
        initialName={dialog?.kind === "rename" ? dialog.name : ""}
        onRename={menu.confirmRename}
        onOpenChange={(open) => {
          if (!open) menu.closeDialog();
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        title={t("graph.delete.title")}
        message={
          dialog?.kind === "delete"
            ? t("graph.delete.confirm", { name: dialog.name })
            : ""
        }
        confirmLabel={t("app.dialog.delete")}
        danger
        onConfirm={menu.confirmDelete}
        onOpenChange={(open) => {
          if (!open) menu.closeDialog();
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === "refused"}
        title={t("graph.delete.refusedTitle")}
        message={dialog?.kind === "refused" ? dialog.message : ""}
        onOpenChange={(open) => {
          if (!open) menu.closeDialog();
        }}
      />
    </>
  );
}
