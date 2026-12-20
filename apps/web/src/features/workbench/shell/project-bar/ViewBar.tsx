"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, MoreHorizontal, PencilLine, Plus } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { t } from "@/lib/i18n";

import { RenameDialog } from "../dialogs/RenameDialog";
import type { ProjectViewEntry, ProjectViewNavigation } from "../project-views";
import {
  MAX_SAVED_VIEWS,
  SAVED_VIEW_TITLE_MAX_LENGTH,
  type SavedPresentationView,
} from "../stage/stage-views-adapter";
import { ModeSwitch } from "./ModeSwitch";
import { viewBarStyles as s } from "./project-bar.styles";
import type { GraphMenuModel } from "./use-graph-menu";

type ViewEntry = Omit<ProjectViewEntry, "graphId"> & {
  readonly graphId: string | null;
};

export interface ViewBarProps extends ProjectViewNavigation {
  readonly graphMenu?: GraphMenuModel | null;
  readonly openGraphId: string | null;
  readonly switchBlocked: string | null;
  readonly openInUse: boolean;
  readonly savedViews: readonly SavedPresentationView[];
  /** Active saved view id when Stage is showing a saved view, else null. */
  readonly activeSavedViewId: string | null;
  /** True when Stage is open (either on a saved view or an ad-hoc view). */
  readonly stageOpen: boolean;
  /** True when the active saved view has local layout/sync tweaks not yet saved back. */
  readonly activeViewDirty: boolean;
  readonly canEdit: boolean;
  /** True when the open Stage layout can be persisted (has >=1 persistable pane). */
  readonly canSaveCurrent: boolean;
  readonly suggestedSaveTitle: string;
  readonly onSelectCanvas: () => void;
  readonly onSelectAdHocView: () => void;
  readonly onSelectSavedView: (viewId: string) => void;
  readonly onSaveNewView: (title: string) => void;
  readonly onUpdateActiveView: () => void;
  readonly onResetActiveView: () => void;
  readonly onRenameView: (viewId: string, title: string) => void;
  readonly onDuplicateView: (viewId: string) => void;
  readonly onDeleteView: (viewId: string) => void;
  readonly onNewBlankView: () => void;
}

type ViewDialog =
  | { readonly kind: "save" }
  | {
      readonly kind: "rename";
      readonly viewId: string;
      readonly title: string;
    };

/** The Views menu spans every graph in the project. Each view retains its
 * owning definition for navigation, links and edits. */
export function ViewBar(props: ViewBarProps) {
  const {
    projectViews,
    openGraphId,
    savedViews,
    activeSavedViewId,
    stageOpen,
    activeViewDirty,
    canEdit,
    canSaveCurrent,
  } = props;
  const [dialog, setDialog] = React.useState<ViewDialog | null>(null);
  const canAdd = canEdit && savedViews.length < MAX_SAVED_VIEWS;
  const canSave = stageOpen && canAdd && canSaveCurrent;
  const openSave = () => setDialog({ kind: "save" });
  // An unsaved Project has no definition id. Its views remain local until saved.
  const views: readonly ViewEntry[] = projectViews.length
    ? projectViews
    : savedViews.map((view) => ({
        graphId: openGraphId,
        graphName: "",
        viewId: view.id,
        title: view.title,
      }));
  const isActive = (view: ViewEntry) =>
    stageOpen &&
    view.graphId === openGraphId &&
    view.viewId === activeSavedViewId;
  const dirtyReason = activeViewDirty ? t("mode.views.saveBeforeSwitch") : null;
  const blocked = (view: ViewEntry) =>
    dirtyReason ?? (view.graphId !== openGraphId ? props.switchBlocked : null);
  const label = (view: ViewEntry) =>
    view.graphName &&
    views.some(
      (other) => other.graphId !== view.graphId && other.title === view.title,
    )
      ? `${view.title} · ${view.graphName}`
      : view.title;
  const select = (view: ViewEntry) => {
    if (blocked(view)) return;
    if (
      view.graphId === null ||
      (view.graphId === openGraphId && !props.openInUse)
    ) {
      props.onSelectSavedView(view.viewId);
      return;
    }
    props.onOpenProjectView(
      { graphId: view.graphId, viewId: view.viewId },
      props.openInUse ? "use" : "edit",
    );
  };

  const dialogs = (
    <>
      <RenameDialog
        open={dialog?.kind === "save"}
        title={t("mode.views.save")}
        label={t("mode.views.name")}
        initialName={props.suggestedSaveTitle}
        submitLabel={t("app.dialog.save")}
        maxLength={SAVED_VIEW_TITLE_MAX_LENGTH}
        acceptUnchanged
        onRename={props.onSaveNewView}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      />
      <RenameDialog
        open={dialog?.kind === "rename"}
        title={t("mode.views.renameTitle")}
        label={t("mode.views.name")}
        initialName={dialog?.kind === "rename" ? dialog.title : ""}
        maxLength={SAVED_VIEW_TITLE_MAX_LENGTH}
        onRename={(title) => {
          if (dialog?.kind === "rename")
            props.onRenameView(dialog.viewId, title);
        }}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      />
    </>
  );

  const active = views.find(isActive);
  const target =
    active && openGraphId !== null
      ? { graphId: openGraphId, viewId: active.viewId }
      : null;
  const hasActions = target || activeViewDirty || canEdit;
  const picker =
    views.length > 0 ? (
      <MenuContent aria-label={t("mode.views.label")}>
        {views.map((view) => {
          const reason = blocked(view);
          const current = isActive(view);
          return (
            <MenuItem
              key={JSON.stringify([view.graphId, view.viewId])}
              data-view-tab={view.viewId}
              data-view-graph={view.graphId}
              aria-current={current ? "page" : undefined}
              disabled={reason !== null}
              title={reason ?? label(view)}
              onClick={() => select(view)}
              hint={
                current ? <Check size={13} aria-hidden="true" /> : undefined
              }
            >
              {label(view)}
            </MenuItem>
          );
        })}
        {canAdd ? (
          <>
            <MenuSeparator />
            {canSave && active ? (
              <MenuItem onClick={openSave}>
                {t("mode.views.saveCurrent")}
              </MenuItem>
            ) : null}
            <MenuItem
              data-add-view-trigger=""
              icon={<Plus size={13} />}
              disabled={activeViewDirty}
              title={dirtyReason ?? undefined}
              onClick={props.onNewBlankView}
            >
              {t("mode.views.new")}
            </MenuItem>
          </>
        ) : null}
      </MenuContent>
    ) : null;

  return (
    <div data-view-bar="" {...stylex.props(s.row)}>
      <ModeSwitch
        mode={stageOpen ? "view" : "canvas"}
        graphMenu={props.graphMenu}
        viewsMenu={picker}
        dirtyReason={dirtyReason}
        onChange={(mode) =>
          mode === "view" ? props.onSelectAdHocView() : props.onSelectCanvas()
        }
      />
      {canSave && !active ? (
        <Button
          variant="ghost"
          size="xs"
          data-save-view-trigger=""
          onClick={openSave}
        >
          {views.length ? t("mode.views.saveAs") : t("mode.views.save")}
        </Button>
      ) : null}
      {target && !props.openInUse ? (
        <Button
          variant="ghost"
          size="xs"
          data-view-use=""
          disabled={activeViewDirty}
          title={dirtyReason ?? undefined}
          onClick={() => props.onOpenProjectView(target, "use")}
        >
          {t("mode.views.use")}
        </Button>
      ) : null}
      {active && hasActions ? (
        <Menu>
          <MenuTrigger
            data-view-actions={active.viewId}
            render={
              <IconButton
                size="sm"
                label={t("mode.views.actions", { title: active.title })}
              />
            }
          >
            <MoreHorizontal size={15} aria-hidden="true" />
          </MenuTrigger>
          <MenuContent align="end">
            {target ? (
              <MenuItem onClick={() => props.onCopyUseLink(target)}>
                {t("mode.views.copyUseLink")}
              </MenuItem>
            ) : null}
            {activeViewDirty && canEdit ? (
              <MenuItem onClick={props.onUpdateActiveView}>
                {t("mode.views.update")}
              </MenuItem>
            ) : null}
            {activeViewDirty ? (
              <MenuItem onClick={props.onResetActiveView}>
                {t("mode.views.reset")}
              </MenuItem>
            ) : null}
            {activeViewDirty && canEdit ? <MenuSeparator /> : null}
            {canEdit ? (
              <MenuItem
                onClick={() =>
                  setDialog({
                    kind: "rename",
                    viewId: active.viewId,
                    title: active.title,
                  })
                }
              >
                {t("mode.views.rename")}
              </MenuItem>
            ) : null}
            {canAdd ? (
              <MenuItem onClick={() => props.onDuplicateView(active.viewId)}>
                {t("mode.views.duplicate")}
              </MenuItem>
            ) : null}
            {canEdit ? (
              <MenuItem
                danger
                onClick={() => props.onDeleteView(active.viewId)}
              >
                {t("mode.views.delete")}
              </MenuItem>
            ) : null}
          </MenuContent>
        </Menu>
      ) : null}
      {active && activeViewDirty ? (
        <span
          role="img"
          aria-label={t("mode.views.unsaved")}
          title={t("mode.views.unsaved")}
          data-view-dirty=""
          {...stylex.props(s.dirty)}
        >
          <PencilLine size={13} aria-hidden="true" />
        </span>
      ) : null}
      {dialogs}
    </div>
  );
}
