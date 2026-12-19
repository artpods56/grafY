"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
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

/** Saved views shown as tabs; the rest wait behind More. */
const INLINE_VIEW_TABS = 4;
type Tab = Omit<ProjectViewEntry, "graphId"> & {
  readonly graphId: string | null;
};

export interface ViewBarProps extends ProjectViewNavigation {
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

/**
 * The project bar's views: `Canvas | View` while the Project has no saved view,
 * then Canvas and the Project's saved views as tabs. The active saved view
 * carries its own actions; a layout the person changed shows a dot until it is
 * saved back or reset.
 */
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
  // An unsaved Project has no definition id. Its tabs remain local until saved.
  const views: readonly Tab[] = projectViews.length
    ? projectViews
    : savedViews.map((view) => ({
        graphId: openGraphId,
        graphName: "",
        viewId: view.id,
        title: view.title,
      }));
  const isActive = (view: Tab) =>
    stageOpen &&
    view.graphId === openGraphId &&
    view.viewId === activeSavedViewId;
  const dirtyReason = activeViewDirty ? t("mode.views.saveBeforeSwitch") : null;
  const blocked = (view: Tab) =>
    dirtyReason ?? (view.graphId !== openGraphId ? props.switchBlocked : null);
  const label = (view: Tab) =>
    view.graphName &&
    views.some(
      (other) => other.graphId !== view.graphId && other.title === view.title,
    )
      ? `${view.title} · ${view.graphName}`
      : view.title;
  const select = (view: Tab) => {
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

  if (views.length === 0) {
    return (
      <span {...stylex.props(s.row)}>
        <ModeSwitch
          mode={stageOpen ? "view" : "canvas"}
          onChange={(mode) =>
            mode === "view" ? props.onSelectAdHocView() : props.onSelectCanvas()
          }
        />
        {canSave ? (
          <Button
            variant="ghost"
            size="xs"
            data-save-view-trigger=""
            onClick={openSave}
          >
            {t("mode.views.save")}
          </Button>
        ) : null}
        {dialogs}
      </span>
    );
  }

  // An active view past the inline tabs takes the last inline place, so its
  // actions stay in reach.
  const hiddenActive = views.slice(INLINE_VIEW_TABS).find(isActive);
  const inline = hiddenActive
    ? [...views.slice(0, INLINE_VIEW_TABS - 1), hiddenActive]
    : views.slice(0, INLINE_VIEW_TABS);
  const overflow = views.filter((view) => !inline.includes(view));

  return (
    <div
      role="group"
      aria-label={t("mode.views.label")}
      data-view-bar=""
      {...stylex.props(s.well)}
    >
      <button
        type="button"
        aria-pressed={!stageOpen}
        data-view-canvas=""
        disabled={activeViewDirty}
        title={dirtyReason ?? undefined}
        onClick={props.onSelectCanvas}
        {...stylex.props(s.tab, !stageOpen && s.on)}
      >
        {t("mode.canvas")}
      </button>
      {inline.map((view) => {
        const active = isActive(view);
        const target =
          active && openGraphId !== null
            ? { graphId: openGraphId, viewId: view.viewId }
            : null;
        return (
          <span
            key={JSON.stringify([view.graphId, view.viewId])}
            {...stylex.props(s.segment, active && s.on)}
          >
            <button
              type="button"
              aria-pressed={active}
              data-view-tab={view.viewId}
              data-view-graph={view.graphId}
              disabled={blocked(view) !== null}
              title={blocked(view) ?? label(view)}
              onClick={() => select(view)}
              {...stylex.props(s.tab, s.tabInSegment)}
            >
              <span {...stylex.props(s.truncate)}>{label(view)}</span>
              {active && activeViewDirty ? (
                <span
                  role="img"
                  aria-label={t("mode.views.unsaved")}
                  title={t("mode.views.unsaved")}
                  data-view-dirty=""
                  {...stylex.props(s.dirty)}
                />
              ) : null}
            </button>
            {active ? (
              <Menu>
                <MenuTrigger
                  aria-label={t("mode.views.actions", { title: view.title })}
                  data-view-actions={view.viewId}
                  {...stylex.props(s.caret)}
                >
                  <ChevronDown size={12} aria-hidden="true" />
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
                          viewId: view.viewId,
                          title: view.title,
                        })
                      }
                    >
                      {t("mode.views.rename")}
                    </MenuItem>
                  ) : null}
                  {canAdd ? (
                    <MenuItem
                      onClick={() => props.onDuplicateView(view.viewId)}
                    >
                      {t("mode.views.duplicate")}
                    </MenuItem>
                  ) : null}
                  {canEdit ? (
                    <MenuItem
                      danger
                      onClick={() => props.onDeleteView(view.viewId)}
                    >
                      {t("mode.views.delete")}
                    </MenuItem>
                  ) : null}
                </MenuContent>
              </Menu>
            ) : null}
          </span>
        );
      })}
      {overflow.length > 0 ? (
        <Menu>
          <MenuTrigger data-view-more="" {...stylex.props(s.tab)}>
            {t("mode.views.more", { count: overflow.length })}
            <ChevronDown size={12} aria-hidden="true" />
          </MenuTrigger>
          <MenuContent align="end">
            {overflow.map((view) => (
              <MenuItem
                key={JSON.stringify([view.graphId, view.viewId])}
                data-view-tab={view.viewId}
                data-view-graph={view.graphId}
                disabled={blocked(view) !== null}
                title={blocked(view) ?? undefined}
                onClick={() => select(view)}
              >
                {label(view)}
              </MenuItem>
            ))}
          </MenuContent>
        </Menu>
      ) : null}
      {stageOpen && activeSavedViewId && openGraphId && !props.openInUse ? (
        <Button
          variant="ghost"
          size="xs"
          data-view-use=""
          disabled={activeViewDirty}
          title={dirtyReason ?? undefined}
          onClick={() =>
            props.onOpenProjectView(
              { graphId: openGraphId, viewId: activeSavedViewId },
              "use",
            )
          }
        >
          {t("mode.views.use")}
        </Button>
      ) : null}
      {stageOpen && activeSavedViewId === null ? (
        <button
          type="button"
          aria-pressed
          data-view-adhoc=""
          {...stylex.props(s.tab, s.on)}
        >
          {t("mode.view")}
        </button>
      ) : null}
      {canSave && activeSavedViewId === null ? (
        <Button
          variant="ghost"
          size="xs"
          data-save-view-trigger=""
          onClick={openSave}
        >
          {t("mode.views.saveAs")}
        </Button>
      ) : null}
      {/* While an unsaved layout is open, Save… is where + would be. */}
      {canAdd && !(canSave && activeSavedViewId === null) ? (
        <Menu>
          <MenuTrigger
            aria-label={t("mode.views.add")}
            data-add-view-trigger=""
            {...stylex.props(s.tab, s.icon)}
          >
            <Plus size={12} aria-hidden="true" />
          </MenuTrigger>
          <MenuContent align="end">
            {canSave ? (
              <MenuItem onClick={openSave}>
                {t("mode.views.saveCurrent")}
              </MenuItem>
            ) : null}
            <MenuItem onClick={props.onNewBlankView}>
              {t("mode.views.new")}
            </MenuItem>
          </MenuContent>
        </Menu>
      ) : null}
      {dialogs}
    </div>
  );
}
