"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import {
  ArrowLeft,
  Check,
  ChevronDown,
  Copy,
  Eye,
  Link2,
  MoreHorizontal,
  Pencil,
  Plus,
  Save,
  Trash2,
  X,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { Notice } from "@/components/ui/notice";
import { useMediaQuery } from "@/hooks/use-media-query";
import { MEDIUM_QUERY } from "@/lib/breakpoints";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { t } from "@/lib/i18n";

import { formatShortcut, isShortcutTarget } from "../commands/keymap";
import { useMacPlatform } from "../commands/useWorkbenchCommands";
import { ConfirmDialog } from "../dialogs/ConfirmDialog";
import { RenameDialog } from "../dialogs/RenameDialog";
import {
  filterProjectViews,
  projectViewLabel,
  projectViewPillSlots,
  type ProjectViewListItem,
  type ProjectViewNavigation,
  type ProjectViewTarget,
} from "../project-views";
import {
  MAX_SAVED_VIEWS,
  SAVED_VIEW_TITLE_MAX_LENGTH,
  type SavedPresentationView,
} from "../stage/stage-views-adapter";
import { viewBarStyles as s } from "./project-bar.styles";
import type { GraphMenuModel } from "./use-graph-menu";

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
    }
  | {
      readonly kind: "delete";
      readonly viewId: string;
      readonly title: string;
    };

type PendingAction =
  | { readonly kind: "canvas" }
  | { readonly kind: "blank" }
  | { readonly kind: "select"; readonly view: ProjectViewListItem }
  | { readonly kind: "use"; readonly target: ProjectViewTarget }
  | { readonly kind: "duplicate"; readonly viewId: string };

function viewKey(view: ProjectViewListItem): string {
  return JSON.stringify([view.graphId, view.viewId]);
}

function PillDivider() {
  return <span aria-hidden="true" {...stylex.props(s.divider)} />;
}

function DirtyDot() {
  return (
    <span
      role="img"
      aria-label={t("mode.views.unsaved")}
      title={t("mode.views.unsaved")}
      data-view-dirty=""
      {...stylex.props(s.dot)}
    />
  );
}

/**
 * Production segmented pill for Canvas and Project Views:
 * - 0 views (on main Canvas): calm `+ View` action (or `View` for viewers).
 * - 1–3 views: inline pill with hairline dividers only between adjacent inactive segments.
 * - 4+ views: bounded inline slots (always keeping the active saved view visible)
 *   + searchable `+N ▾` popover (anchored start, expanding rightward) + `+`.
 * - Active View controls live inline inside the lifted active segment (`⋯`, inline Save
 *   when dirty, Save + `×` for an unsaved/preview layout).
 */
export function ViewBar(props: ViewBarProps) {
  const switchHint = React.useId();
  const saveHint = React.useId();
  const {
    graphMenu,
    projectViews,
    openGraphId,
    savedViews,
    activeSavedViewId,
    stageOpen,
    activeViewDirty,
    canEdit,
    canSaveCurrent,
    suggestedSaveTitle,
  } = props;
  const [dialog, setDialog] = React.useState<ViewDialog | null>(null);
  const [popoverOpen, setPopoverOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [pending, setPending] = React.useState<PendingAction | null>(null);
  const anchorRef = React.useRef<HTMLButtonElement>(null);
  const selectedRowRef = React.useRef<HTMLButtonElement>(null);
  const medium = useMediaQuery(MEDIUM_QUERY);
  const mac = useMacPlatform();

  const activePending = activeViewDirty ? pending : null;

  const canAdd = canEdit && savedViews.length < MAX_SAVED_VIEWS;
  const openSave = () => setDialog({ kind: "save" });

  // An unsaved Project has no definition id. Its views remain local until saved.
  const views: readonly ProjectViewListItem[] = projectViews.length
    ? projectViews
    : savedViews.map((view) => ({
        graphId: openGraphId,
        graphName: "",
        viewId: view.id,
        title: view.title,
      }));

  const isActiveSaved = (view: ProjectViewListItem) =>
    stageOpen &&
    view.graphId === openGraphId &&
    view.viewId === activeSavedViewId;

  const activeSaved = views.find(isActiveSaved) ?? null;
  const isDraftActive = stageOpen && activeSaved === null;
  const canvasActive = !stageOpen;

  const mainGraph = graphMenu?.graphs[0] ?? null;
  const openGraph = graphMenu?.openGraph ?? null;
  const inCallable = Boolean(
    graphMenu &&
    (graphMenu.backLabel !== null ||
      (openGraph !== null &&
        mainGraph !== null &&
        openGraph.id !== mainGraph.id)),
  );
  const callableName = openGraph?.name ?? "";

  const crossGraphBlocked = (view: ProjectViewListItem): string | null =>
    view.graphId !== openGraphId ? props.switchBlocked : null;

  const execute = (action: PendingAction) => {
    switch (action.kind) {
      case "canvas":
        props.onSelectCanvas();
        return;
      case "blank":
        props.onNewBlankView();
        return;
      case "use":
        props.onOpenProjectView(action.target, "use");
        return;
      case "duplicate":
        props.onDuplicateView(action.viewId);
        return;
      case "select": {
        const { view } = action;
        if (crossGraphBlocked(view)) return;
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
      }
    }
  };

  const request = (action: PendingAction) => {
    if (
      action.kind === "select" &&
      isActiveSaved(action.view) &&
      !props.openInUse
    ) {
      props.onSelectSavedView(action.view.viewId);
      return;
    }
    if (action.kind === "select" && crossGraphBlocked(action.view)) return;
    if (activeViewDirty) {
      setPending(action);
      return;
    }
    execute(action);
  };

  const resolvePending = (mode: "update" | "discard") => {
    const held = activePending;
    setPending(null);
    if (mode === "update") {
      props.onUpdateActiveView();
    } else {
      props.onResetActiveView();
    }
    if (held) execute(held);
  };

  const limit = medium ? (activeSaved && activeViewDirty ? 1 : 2) : 3;
  const { inline, overflow } = projectViewPillSlots(views, activeSaved, limit);
  const emptyCalm = views.length === 0 && !stageOpen && !inCallable;

  const matches = filterProjectViews(views, query);
  const firstEnabled = matches.find((view) => !crossGraphBlocked(view));

  React.useLayoutEffect(() => {
    if (popoverOpen && !query) {
      selectedRowRef.current?.scrollIntoView?.({ block: "nearest" });
    }
  }, [popoverOpen, query]);

  React.useEffect(() => {
    if (views.length === 0) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        event.key.toLowerCase() === "k" &&
        !event.defaultPrevented &&
        !isComposingKeyEvent(event) &&
        !document.querySelector('[role="dialog"][aria-modal="true"]') &&
        (popoverOpen || isShortcutTarget(event.target))
      ) {
        event.preventDefault();
        if (!event.repeat) setPopoverOpen((value) => !value);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [popoverOpen, views.length]);

  const onCanvasClick = () => {
    if (stageOpen) {
      request({ kind: "canvas" });
      return;
    }
    if (inCallable && graphMenu) {
      if (graphMenu.backLabel !== null) {
        graphMenu.back();
      } else if (mainGraph) {
        graphMenu.switchTo(mainGraph.id);
      }
    }
  };

  const canvasLabel =
    inCallable && canvasActive && callableName
      ? t("mode.views.canvasWithSubgraph", { name: callableName })
      : t("mode.canvas");
  const canvasTitle =
    inCallable && canvasActive
      ? (graphMenu?.backLabel ?? t("graph.backToCanvas"))
      : t("mode.canvas");

  const activeTarget: ProjectViewTarget | null =
    activeSaved && openGraphId !== null
      ? { graphId: openGraphId, viewId: activeSaved.viewId }
      : null;
  const hasSavedActions = Boolean(
    activeTarget || activeViewDirty || canEdit || canAdd,
  );
  const draftTitle = suggestedSaveTitle || t("mode.views.untitled");
  const lastViewActive = isDraftActive
    ? true
    : inline.length > 0 && isActiveSaved(inline[inline.length - 1]!);
  const findShortcut = formatShortcut({ key: "k", mod: true }, mac);

  const addTrigger = canAdd ? (
    <Tooltip label={t("mode.views.newBlank")} side="bottom">
      <button
        ref={overflow > 0 ? undefined : anchorRef}
        type="button"
        data-add-view-trigger=""
        aria-label={t("mode.views.newBlank")}
        onClick={() => request({ kind: "blank" })}
        {...stylex.props(s.tab, s.iconTab)}
      >
        <Plus size={13} aria-hidden="true" />
        {emptyCalm ? t("mode.view") : null}
      </button>
    </Tooltip>
  ) : emptyCalm ? (
    <button
      type="button"
      data-view-calm=""
      aria-label={t("mode.view")}
      onClick={props.onSelectAdHocView}
      {...stylex.props(s.tab, s.fixed)}
    >
      {t("mode.view")}
    </button>
  ) : null;

  const dirtyBannerActions = (
    <div {...stylex.props(s.dirtyActions)}>
      {canEdit ? (
        <Button
          size="xs"
          variant="secondary"
          onClick={() => resolvePending("update")}
        >
          {t("mode.views.update")}
        </Button>
      ) : null}
      <Button
        size="xs"
        variant="ghost"
        onClick={() => resolvePending("discard")}
      >
        {t("mode.views.discardChanges")}
      </Button>
      <Button size="xs" variant="ghost" onClick={() => setPending(null)}>
        {t("mode.views.keepEditing")}
      </Button>
    </div>
  );

  const bar = (
    <div data-view-bar="" {...stylex.props(s.row)}>
      {props.switchBlocked ? (
        <span hidden id={switchHint}>
          {props.switchBlocked}
        </span>
      ) : null}
      {!canSaveCurrent ? (
        <span hidden id={saveHint}>
          {t("mode.views.saveDisabled")}
        </span>
      ) : null}
      <Popover.Root
        open={popoverOpen}
        onOpenChange={(next) => {
          setPopoverOpen(next);
          if (!next) setQuery("");
        }}
      >
        {emptyCalm ? (
          addTrigger
        ) : (
          <div
            role="group"
            aria-label={t("mode.views.canvasAndViews")}
            data-view-pill=""
            {...stylex.props(s.well)}
          >
            <button
              type="button"
              data-view-canvas={inCallable ? callableName : ""}
              aria-pressed={canvasActive}
              title={canvasTitle}
              disabled={
                inCallable && canvasActive && graphMenu?.canSwitch === false
              }
              onClick={onCanvasClick}
              {...stylex.props(
                s.tab,
                canvasActive && s.activeTab,
                !inCallable && s.fixed,
              )}
            >
              {inCallable && canvasActive ? (
                <ArrowLeft size={13} aria-hidden="true" />
              ) : null}
              <span {...stylex.props(s.title)}>{canvasLabel}</span>
            </button>

            {inline.map((view, idx) => {
              const selected = isActiveSaved(view);
              const prevActive =
                idx === 0 ? canvasActive : isActiveSaved(inline[idx - 1]!);
              const label = projectViewLabel(view, views);
              const reason = crossGraphBlocked(view);
              const key = viewKey(view);
              return (
                <React.Fragment key={key}>
                  {!prevActive && !selected ? <PillDivider /> : null}
                  {selected ? (
                    <span {...stylex.props(s.activeSegment)}>
                      <button
                        type="button"
                        data-view-tab={view.viewId}
                        data-view-graph={view.graphId ?? undefined}
                        aria-current="page"
                        aria-pressed="true"
                        title={label}
                        onClick={() => request({ kind: "select", view })}
                        {...stylex.props(s.tab, s.tabInSegment)}
                      >
                        <span {...stylex.props(s.title)}>{label}</span>
                        {activeViewDirty ? <DirtyDot /> : null}
                      </button>
                      {activeViewDirty && canEdit ? (
                        <button
                          type="button"
                          data-view-inline-save=""
                          aria-label={t("mode.views.update")}
                          title={t("mode.views.update")}
                          onClick={props.onUpdateActiveView}
                          {...stylex.props(s.segmentAction)}
                        >
                          <Save size={12} aria-hidden="true" />
                        </button>
                      ) : null}
                      {hasSavedActions ? (
                        <Menu>
                          <MenuTrigger
                            data-view-actions={view.viewId}
                            render={
                              <button
                                type="button"
                                aria-label={t("mode.views.actions", {
                                  title: view.title,
                                })}
                                title={t("mode.views.actions", {
                                  title: view.title,
                                })}
                                {...stylex.props(s.segmentAction)}
                              />
                            }
                          >
                            <MoreHorizontal size={13} aria-hidden="true" />
                          </MenuTrigger>
                          <MenuContent align="start">
                            {activeTarget ? (
                              <MenuItem
                                icon={<Link2 size={14} />}
                                onClick={() =>
                                  props.onCopyUseLink(activeTarget)
                                }
                              >
                                {t("mode.views.copyUseLink")}
                              </MenuItem>
                            ) : null}
                            {activeTarget && !props.openInUse ? (
                              <MenuItem
                                data-view-use=""
                                icon={<Eye size={14} />}
                                onClick={() =>
                                  request({
                                    kind: "use",
                                    target: activeTarget,
                                  })
                                }
                              >
                                {t("mode.views.openUse")}
                              </MenuItem>
                            ) : null}
                            {activeViewDirty && canEdit ? (
                              <MenuItem
                                icon={<Save size={14} />}
                                onClick={props.onUpdateActiveView}
                              >
                                {t("mode.views.update")}
                              </MenuItem>
                            ) : null}
                            {activeViewDirty ? (
                              <MenuItem onClick={props.onResetActiveView}>
                                {t("mode.views.reset")}
                              </MenuItem>
                            ) : null}
                            {(activeTarget || activeViewDirty) &&
                            (canEdit || canAdd) ? (
                              <MenuSeparator />
                            ) : null}
                            {canEdit ? (
                              <MenuItem
                                icon={<Pencil size={14} />}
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
                                icon={<Copy size={14} />}
                                onClick={() =>
                                  request({
                                    kind: "duplicate",
                                    viewId: view.viewId,
                                  })
                                }
                              >
                                {t("mode.views.duplicate")}
                              </MenuItem>
                            ) : null}
                            {canEdit ? (
                              <MenuItem
                                danger
                                icon={<Trash2 size={14} />}
                                onClick={() =>
                                  setDialog({
                                    kind: "delete",
                                    viewId: view.viewId,
                                    title: view.title,
                                  })
                                }
                              >
                                {t("mode.views.delete")}
                              </MenuItem>
                            ) : null}
                          </MenuContent>
                        </Menu>
                      ) : null}
                    </span>
                  ) : (
                    <button
                      type="button"
                      data-view-tab={view.viewId}
                      data-view-graph={view.graphId ?? undefined}
                      aria-pressed="false"
                      disabled={reason !== null}
                      aria-describedby={reason ? switchHint : undefined}
                      title={reason ?? label}
                      onClick={() => request({ kind: "select", view })}
                      {...stylex.props(s.tab, s.savedTab)}
                    >
                      <span {...stylex.props(s.title)}>{label}</span>
                    </button>
                  )}
                </React.Fragment>
              );
            })}

            {isDraftActive ? (
              <span
                data-view-draft=""
                {...stylex.props(s.activeSegment, s.activeSegmentDraft)}
              >
                <span
                  aria-current="page"
                  title={draftTitle}
                  {...stylex.props(s.tab, s.tabInSegment, s.draftText)}
                >
                  <span {...stylex.props(s.title)}>{draftTitle}</span>
                </span>
                {canAdd ? (
                  <Tooltip
                    label={t("mode.views.save")}
                    side="bottom"
                    disabled={!canSaveCurrent}
                  >
                    <button
                      type="button"
                      data-save-view-trigger=""
                      aria-label={t("mode.views.save")}
                      title={
                        canSaveCurrent
                          ? undefined
                          : t("mode.views.saveDisabled")
                      }
                      aria-describedby={!canSaveCurrent ? saveHint : undefined}
                      disabled={!canSaveCurrent}
                      onClick={openSave}
                      {...stylex.props(s.segmentAction)}
                    >
                      <Save size={12} aria-hidden="true" />
                    </button>
                  </Tooltip>
                ) : null}
                <Tooltip label={t("mode.views.dismiss")} side="bottom">
                  <button
                    type="button"
                    data-dismiss-view=""
                    aria-label={t("mode.views.dismiss")}
                    onClick={() => request({ kind: "canvas" })}
                    {...stylex.props(s.segmentAction)}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                </Tooltip>
              </span>
            ) : null}

            {overflow > 0 ? (
              <>
                {!lastViewActive ? <PillDivider /> : null}
                <Popover.Trigger
                  ref={anchorRef}
                  data-view-overflow={overflow}
                  aria-keyshortcuts="Meta+K Control+K"
                  aria-label={t("mode.views.findPlaceholder", {
                    count: views.length,
                  })}
                  title={t("mode.views.findHint", { shortcut: findShortcut })}
                  {...stylex.props(s.tab, s.iconTab)}
                >
                  +{overflow}
                  <ChevronDown size={12} aria-hidden="true" />
                </Popover.Trigger>
              </>
            ) : null}

            {addTrigger &&
            overflow === 0 &&
            !lastViewActive &&
            inline.length > 0 ? (
              <PillDivider />
            ) : null}
            {addTrigger}
          </div>
        )}

        <Popover.Portal>
          <Popover.Positioner
            anchor={anchorRef}
            align="start"
            sideOffset={8}
            {...stylex.props(s.positioner)}
          >
            <Popover.Popup
              aria-label={t("mode.views.navigate")}
              initialFocus={(type) => type !== "touch"}
              {...stylex.props(s.panel)}
            >
              <TextInput
                type="search"
                data-view-search=""
                aria-label={t("mode.views.find")}
                placeholder={t("mode.views.findPlaceholder", {
                  count: views.length,
                })}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (isComposingKeyEvent(event.nativeEvent)) {
                    event.stopPropagation();
                    return;
                  }
                  if (
                    event.key === "Escape" ||
                    ((event.metaKey || event.ctrlKey) &&
                      event.key.toLowerCase() === "k")
                  ) {
                    return;
                  }
                  event.stopPropagation();
                  if (event.key === "Enter" && firstEnabled) {
                    event.preventDefault();
                    setPopoverOpen(false);
                    setQuery("");
                    request({ kind: "select", view: firstEnabled });
                  }
                }}
              />
              <div aria-label={t("mode.views.label")} {...stylex.props(s.list)}>
                {matches.map((view) => {
                  const active = isActiveSaved(view);
                  const label = projectViewLabel(view, views);
                  const reason = crossGraphBlocked(view);
                  return (
                    <Button
                      key={viewKey(view)}
                      ref={active ? selectedRowRef : undefined}
                      variant="ghost"
                      size="sm"
                      data-view-row={view.viewId}
                      data-view-graph={view.graphId ?? undefined}
                      aria-current={active ? "page" : undefined}
                      disabled={reason !== null}
                      aria-describedby={reason ? switchHint : undefined}
                      title={reason ?? label}
                      xstyle={s.rowButton}
                      onClick={() => {
                        setPopoverOpen(false);
                        request({ kind: "select", view });
                      }}
                    >
                      <span {...stylex.props(s.rowLabel)}>{label}</span>
                      {active && activeViewDirty ? <DirtyDot /> : null}
                      {active ? <Check size={14} aria-hidden="true" /> : null}
                    </Button>
                  );
                })}
                {matches.length > 0 && !firstEnabled ? (
                  <span role="status">{props.switchBlocked}</span>
                ) : null}
                {matches.length === 0 ? (
                  <div role="status" {...stylex.props(s.empty)}>
                    {views.length > 0
                      ? t("mode.views.noMatch")
                      : t("mode.views.empty")}
                  </div>
                ) : null}
              </div>
            </Popover.Popup>
          </Popover.Positioner>
        </Popover.Portal>
      </Popover.Root>

      {activePending ? (
        <div data-view-dirty-banner="" {...stylex.props(s.dirtyBannerWrap)}>
          <Notice
            tone="warning"
            variant="banner"
            xstyle={s.dirtyBanner}
            action={dirtyBannerActions}
          >
            {t("mode.views.dirtyBanner")}
          </Notice>
        </div>
      ) : null}

      <RenameDialog
        open={dialog?.kind === "save"}
        title={t("mode.views.save")}
        label={t("mode.views.name")}
        initialName={suggestedSaveTitle}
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
          if (dialog?.kind === "rename") {
            props.onRenameView(dialog.viewId, title);
          }
        }}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      />
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        title={t("mode.views.deleteTitle")}
        message={
          dialog?.kind === "delete"
            ? t("mode.views.deleteConfirm", { title: dialog.title })
            : ""
        }
        confirmLabel={t("app.dialog.delete")}
        danger
        onConfirm={() => {
          if (dialog?.kind === "delete") {
            props.onDeleteView(dialog.viewId);
          }
        }}
        onOpenChange={(open) => {
          if (!open) setDialog(null);
        }}
      />
    </div>
  );
  return <TooltipProvider>{bar}</TooltipProvider>;
}
