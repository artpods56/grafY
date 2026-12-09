"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import type { ArtifactRef } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { GraphCommand } from "../../authoring/graph-document";
import { PaneShell } from "../../artifacts/presentation/PaneShell";
import { isShortcutTarget } from "../commands/keymap";
import {
  DecisionQueueBanners,
  DecisionQueueHeader,
} from "./DecisionQueueHeader";
import {
  DecisionQueuePane,
  type DecisionQueueCandidate,
  type DecisionQueueItem,
} from "./DecisionQueuePane";
import type {
  PaneSource,
  SplitAxis,
  StagePane,
  StageView,
} from "./stage-types";
import { StageHost } from "./StageHost";
import { StagePaneHost } from "./StagePaneHost";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import { samePaneSource, type PaneSourceOption } from "./PaneSourcePicker";
import {
  useDecisionQueueSession,
  type DecisionOriginInput,
} from "./useDecisionQueueSession";

const s = stylex.create({
  title: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  banners: { display: "grid", minWidth: 0 },
  bannerText: {
    margin: 0,
    paddingBlock: tokens.space1,
    fontSize: tokens.fontSizeSm,
    color: tokens.colorDanger,
  },
  /** The queue's own notice, at reading width rather than centred in a void. */
  notice: {
    display: "grid",
    justifyItems: "center",
    alignContent: "center",
    gap: tokens.space3,
    height: "100%",
    padding: tokens.space6,
    boxSizing: "border-box",
    maxWidth: 480,
    marginInline: "auto",
    textAlign: "center",
  },
  noticeTitle: {
    margin: 0,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    color: tokens.colorText,
  },
  noticeBody: {
    margin: 0,
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorMuted,
  },
});

export interface DecisionQueueBridgeProps {
  readonly stageView: StageView;
  /** The phone frame: the header collapses to icons and gains Back. */
  readonly compact: boolean;
  readonly workspaceId: string;
  /** The `table.apply_decisions` step under review. */
  readonly nodeId: string;
  /** Its title, for the header and the pane's accessible name. */
  readonly nodeTitle: string;
  readonly nodeConfig: Readonly<Record<string, unknown>>;
  /** The table the queue reads: the step's `items` input. Null until it has one. */
  readonly itemsArtifactRef: ArtifactRef | null;
  /** The origin holding the step's authored decisions, if it has one. */
  readonly decisionsOrigin: DecisionOriginInput | null;
  readonly canEdit: boolean;
  /** Who signs the decisions this person saves. */
  readonly actorName: string | null;
  readonly commitCommands: (commands: GraphCommand[]) => Promise<void>;
  readonly options: readonly PaneSourceOption[];
  readonly onBack: () => void;
  readonly onShowOnCanvas?: () => void;
  /** Opens this step's settings, where the missing column is set. */
  readonly onOpenNodeSettings?: () => void;
  readonly onToggleMaximize: (paneId: string) => void;
  readonly onActivatePane: (paneId: string) => void;
  readonly onResizeSplit: (splitId: string, ratio: number) => void;
  readonly onSplitPane: (
    paneId: string,
    axis: SplitAxis,
    source: PaneSource,
  ) => void;
  readonly onClosePane: (paneId: string) => void;
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
}

/**
 * What the queue cannot run without, in a person's words. A step with no table
 * has nothing to read; one with no key column cannot hold a decision that
 * survives a re-run.
 */
export function missingQueueInput(
  itemsArtifactRef: ArtifactRef | null,
  hasConfig: boolean,
): { readonly lead: string; readonly body: string } | null {
  if (!itemsArtifactRef) {
    return {
      lead: "This step has no table to review yet.",
      body: "Run it, or wire a table into its Items input. The queue reads the step's latest result.",
    };
  }
  if (!hasConfig) {
    return {
      lead: "The step needs a key column before it can hold decisions.",
      body: "Pick the column that names each record, so a decision still lands on the same row after the table is re-run.",
    };
  }
  return null;
}

/**
 * The decision queue of one `table.apply_decisions` step in the Stage: its list
 * beside the map it reviews, one draft between them. Save authors a new
 * decisions table and retargets the step's `decisions` origin with it.
 *
 * Keys: J and K page the queue, X approves the item in hand and moves on, V, M
 * and P choose the map tool, and ⌘S saves every unsaved decision — including
 * from inside a field, which is where a person is when they want it.
 */
export function DecisionQueueBridge({
  stageView,
  compact,
  workspaceId,
  nodeId,
  nodeTitle,
  nodeConfig,
  itemsArtifactRef,
  decisionsOrigin,
  canEdit,
  actorName,
  commitCommands,
  options,
  onBack,
  onShowOnCanvas,
  onOpenNodeSettings,
  onToggleMaximize,
  onActivatePane,
  onResizeSplit,
  onSplitPane,
  onClosePane,
  onSetSource,
}: DecisionQueueBridgeProps) {
  const session = useDecisionQueueSession({
    workspaceId,
    nodeId,
    nodeConfig,
    itemsArtifactRef,
    decisionsOrigin,
    canEdit,
    actorName,
    commitCommands,
  });
  const {
    activeItem,
    approveAndNext,
    dirtyCount,
    saveAll,
    selectKey,
    selectNext,
    selectPrev,
    setToolMode,
  } = session;

  // A row the person acts on from the list may not be the one in hand. Taking
  // it first is one selection, so the action that follows is about that record.
  const take = (key: string) => {
    if (key !== activeItem?.key) selectKey(key);
  };
  const onPickCandidate = (
    item: DecisionQueueItem,
    candidate: DecisionQueueCandidate,
  ) => {
    take(item.key);
    session.pickCandidate(candidate.id);
  };
  const onEditField = (
    item: DecisionQueueItem,
    columnId: string,
    value: unknown,
  ) => {
    take(item.key);
    session.editField(columnId, value);
  };
  const onSetNote = (item: DecisionQueueItem, note: string) => {
    take(item.key);
    session.setNote(note);
  };
  const onApprove = (item: DecisionQueueItem) => {
    take(item.key);
    session.approveItem();
  };
  const onReject = (item: DecisionQueueItem) => {
    take(item.key);
    session.rejectItem();
  };
  const onRevert = (key: string) => {
    take(key);
    session.revertDecision();
  };
  const onDiscardDraft = (key: string) => {
    take(key);
    session.discardDraft();
  };

  const hasActiveItem = activeItem !== null;
  React.useEffect(() => {
    const onSaveKey = (event: KeyboardEvent) => {
      if (event.isComposing) return;
      if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
      if (event.key.toLowerCase() !== "s") return;
      if (!canEdit || dirtyCount === 0) return;
      event.preventDefault();
      event.stopPropagation();
      void saveAll();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (!isShortcutTarget(event.target)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (key === "j") selectNext();
      else if (key === "k") selectPrev();
      else if (key === "x" && canEdit && hasActiveItem) approveAndNext();
      else if (key === "v") setToolMode("select");
      else if (key === "m") setToolMode("move-pin");
      else if (key === "p") setToolMode("drop-pin");
      else return;
      event.preventDefault();
    };
    // Capture, so ⌘S wins over the field the person is typing in.
    window.addEventListener("keydown", onSaveKey, true);
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onSaveKey, true);
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [
    approveAndNext,
    canEdit,
    dirtyCount,
    hasActiveItem,
    saveAll,
    selectNext,
    selectPrev,
    setToolMode,
  ]);

  const openSources = Object.values(stageView.panes).map((pane) => pane.source);
  const missing = missingQueueInput(itemsArtifactRef, session.config !== null);
  const setFilter = session.setFilter;

  const renderDecisionQueueSlot = (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
    windowControls: React.ReactNode,
  ) => (
    <PaneShell
      ariaLabel={nodeTitle}
      paneId={pane.id}
      markers={{
        "decision-queue-pane": "true",
        "decision-tool": session.toolMode,
      }}
      maximized={meta.isMaximized}
      active={meta.isActive && meta.paneCount > 1}
      headerLeading={<span {...stylex.props(s.title)}>{nodeTitle}</span>}
      headerActions={windowControls}
    >
      {missing ? (
        <div data-decision-unconfigured="" {...stylex.props(s.notice)}>
          <h2 {...stylex.props(s.noticeTitle)}>{missing.lead}</h2>
          <p {...stylex.props(s.noticeBody)}>{missing.body}</p>
          {onOpenNodeSettings ? (
            <Button variant="secondary" size="sm" onClick={onOpenNodeSettings}>
              Open step settings
            </Button>
          ) : null}
        </div>
      ) : (
        <DecisionQueuePane
          items={session.visibleItems}
          activeItem={session.activeItem}
          columns={session.columns}
          canEdit={canEdit}
          filter={session.filter}
          onShowAll={() => setFilter("all")}
          onSelectKey={selectKey}
          onPickCandidate={onPickCandidate}
          onEditField={onEditField}
          onSetNote={onSetNote}
          onApprove={onApprove}
          onReject={onReject}
          onRevert={onRevert}
          onDiscardDraft={onDiscardDraft}
        />
      )}
    </PaneShell>
  );

  const banners = (
    <div {...stylex.props(s.banners)}>
      {session.error ? (
        <p
          data-decision-load-error=""
          role="alert"
          {...stylex.props(s.bannerText)}
        >
          {session.error}
        </p>
      ) : null}
      <DecisionQueueBanners
        canEdit={canEdit}
        saving={session.saving}
        saveError={session.saveError}
        onRetrySave={() => void saveAll()}
        conflict={session.conflict}
        onResolveConflict={session.resolveConflict}
        orphanKeys={session.orphanKeys}
        onPruneOrphans={session.pruneOrphans}
        activeItemHasNewData={session.activeItem?.hasNewData ?? false}
        onKeepDecisionForNewData={session.keepDecisionForNewData}
        onRevertDecision={session.revertDecision}
      />
    </div>
  );

  return (
    <StageHost
      view={stageView}
      compact={compact}
      label="Review decisions"
      header={
        <DecisionQueueHeader
          title={nodeTitle}
          compact={compact}
          onBack={onBack}
          index={session.activeIndex}
          total={session.visibleItems.length}
          onPrev={selectPrev}
          onNext={selectNext}
          filter={session.filter}
          counts={session.counts}
          onFilterChange={setFilter}
          canEdit={canEdit}
          dirtyCount={dirtyCount}
          saving={session.saving}
          hasActiveItem={hasActiveItem}
          onSave={() => void saveAll()}
          onApproveAndNext={approveAndNext}
          onShowOnCanvas={onShowOnCanvas}
        />
      }
      banners={banners}
      onCloseStage={onBack}
      onToggleMaximize={onToggleMaximize}
      onActivatePane={onActivatePane}
      onResizeSplit={onResizeSplit}
      paneLabel={(pane, paneIndex) => {
        if (pane.source.kind === "decision-queue") return nodeTitle;
        return (
          options.find((option) => samePaneSource(option.source, pane.source))
            ?.label ?? `Pane ${paneIndex + 1}`
        );
      }}
      renderPane={(pane, meta) => (
        <StagePaneHost
          pane={pane}
          meta={meta}
          options={options}
          openSources={openSources}
          mapEditOverlay={session.editOverlay ?? undefined}
          onSplit={onSplitPane}
          onClosePane={onClosePane}
          onToggleMaximize={onToggleMaximize}
          onSetSource={onSetSource}
          renderDecisionQueueSlot={renderDecisionQueueSlot}
        />
      )}
    />
  );
}
