"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { SWRConfig, unstable_serialize } from "swr";

import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  CARD_TEXT_VALUE_BYTES,
  cardTextKey,
} from "@/features/workbench/artifacts/artifact-renderers/card-text";
import { SequenceReviewBridge } from "@/features/workbench/shell/stage/SequenceReviewBridge";
import {
  INITIAL_STAGE_STATE,
  reduceStage,
  type StageAction,
} from "@/features/workbench/shell/stage/stage-layout-reducer";
import type { StageView } from "@/features/workbench/shell/stage/stage-types";
import {
  initialReviewState,
  reviewReducer,
  type ReviewAction,
  type ReviewState,
} from "@/features/workbench/shell/review/review-reducer";
import type { ReviewView } from "@/features/workbench/shell/review/review-view";
import type { ArtifactRef } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

const WORKSPACE = "sandbox";
const COUNT = 24;
const FAILED = [6, 17];

const s = stylex.create({
  root: {
    display: "grid",
    gridTemplateRows: "auto minmax(0, 1fr)",
    gap: tokens.space3,
    height: "100dvh",
    padding: tokens.space3,
    boxSizing: "border-box",
    backgroundColor: tokens.colorBg,
  },
  stage: {
    position: "relative",
    minHeight: 0,
    marginInline: "auto",
    width: "100%",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
    borderRadius: tokens.radiusMd,
    overflow: "hidden",
    backgroundColor: tokens.colorSurface,
  },
  phone: { maxWidth: 390 },
});

function ref(id: string): ArtifactRef {
  return { artifact_id: id, artifact_type: "scalar.text", schema_version: 1 };
}

const outputs = Array.from({ length: COUNT }, (_, i) => ref(`text-${i + 1}`));
const sources = Array.from({ length: COUNT }, (_, i) => ref(`page-${i + 1}`));

function pageText(page: number): string {
  return [
    `Parish register, folio ${page}.`,
    "",
    `Baptisms entered this ${page}th day of the month, in the presence of the`,
    "godparents named below. The hand changes at the foot of the page and the",
    "ink is faded along the gutter; the last two lines are partly illegible.",
  ].join("\n");
}

// The panes read stored text through SWR; the sandbox has no API, so every
// key the reader asks for is answered here.
const fallback: Record<string, unknown> = {};
for (let i = 0; i < COUNT; i += 1) {
  fallback[
    unstable_serialize(
      cardTextKey(WORKSPACE, `text-${i + 1}`, CARD_TEXT_VALUE_BYTES),
    )
  ] = { text: pageText(i + 1), truncated: false };
  fallback[
    unstable_serialize(
      cardTextKey(WORKSPACE, `page-${i + 1}`, CARD_TEXT_VALUE_BYTES),
    )
  ] = {
    text: `[Scan of folio ${i + 1}: the sandbox has no stored pictures.]\n\n${pageText(i + 1)}`,
    truncated: false,
  };
}

function useFixtureView(): ReviewView {
  const [state, setState] = React.useState<ReviewState>(() =>
    reviewReducer(
      initialReviewState(),
      { type: "loaded", count: COUNT, failedCount: FAILED.length },
      () => undefined,
    ),
  );
  const [sourceLevel, setSourceLevel] = React.useState("origin:scans");
  const dispatch = React.useCallback((action: ReviewAction) => {
    setState((current) => reviewReducer(current, action, () => undefined));
  }, []);
  return {
    workspaceId: WORKSPACE,
    state,
    dispatch,
    stepTitle: "Read document",
    outputTitle: "Transcription",
    outputs: [
      {
        nodeId: "read",
        port: "text",
        stepTitle: "Read document",
        outputTitle: "Transcription",
      },
      {
        nodeId: "summary",
        port: "text",
        stepTitle: "Summarise",
        outputTitle: "Summary",
      },
    ],
    current: { nodeId: "read", port: "text" },
    onPickOutput: () => undefined,
    unit: "page",
    levels: [
      {
        key: "origin:scans",
        title: "Pages",
        refs: sources,
        aligned: true,
        previewKind: "text",
        visual: false,
      },
    ],
    sourceLevel,
    onPickSource: setSourceLevel,
    entryAt: (index) => {
      if (state.filter === "failed") {
        const at = FAILED[index] ?? 0;
        return {
          output: null,
          source: sources[at] ?? null,
          sourceAligned: true,
          failure: {
            index: at,
            ref: sources[at] ?? null,
            reason: "The model returned no text for this page.",
          },
        };
      }
      return {
        output: outputs[index] ?? null,
        source: sources[index] ?? null,
        sourceAligned: true,
        failure: null,
      };
    },
    previewKindOf: () => "text",
    thumbnailOf: () => null,
    banner: {
      kind: "outOfDate",
      text: "This output was made before the step changed. Run to update it.",
      action: { label: "Run Read document", onClick: () => undefined },
    },
    empty: null,
    onShowOnCanvas: () => undefined,
  };
}

const INITIAL_SPIKE_STAGE_VIEW: StageView = {
  id: "review-spike",
  root: {
    kind: "split",
    id: "s0",
    axis: "row",
    ratio: 0.5,
    first: { kind: "leaf", paneId: "p0" },
    second: { kind: "leaf", paneId: "p1" },
  },
  panes: {
    p0: { id: "p0", source: { kind: "review-slot", role: "source" } },
    p1: { id: "p1", source: { kind: "review-slot", role: "output" } },
  },
  activePaneId: "p1",
  maximizedPaneId: null,
  coordinator: {
    kind: "sequence-review",
    nodeId: "read",
    port: "text",
    itemIndex: 0,
    compare: null,
    history: null,
  },
};

/** Review's reader over fixture pages, on a desk and on a phone. */
export function ReviewSpike() {
  const [size, setSize] = React.useState("desk");
  const [stageState, setStageState] = React.useState(() =>
    reduceStage(
      INITIAL_STAGE_STATE,
      { kind: "open_view", view: INITIAL_SPIKE_STAGE_VIEW },
      () => undefined,
    ),
  );
  const dispatchStage = React.useCallback((action: StageAction) => {
    setStageState((current) => reduceStage(current, action, () => undefined));
  }, []);
  const view = useFixtureView();
  const compact = size === "phone";
  const stageView = stageState.view ?? INITIAL_SPIKE_STAGE_VIEW;
  return (
    <SWRConfig value={{ fallback }}>
      <div {...stylex.props(s.root)}>
        <SegmentedControl
          aria-label="Size"
          value={size}
          options={[
            { value: "desk", label: "Desk" },
            { value: "phone", label: "Phone" },
          ]}
          onValueChange={setSize}
        />
        <div {...stylex.props(s.stage, compact && s.phone)}>
          <SequenceReviewBridge
            reviewView={view}
            stageView={stageView}
            compact={compact}
            options={[]}
            onBack={() => undefined}
            onToggleMaximize={(paneId) =>
              dispatchStage({ kind: "toggle_maximize", paneId })
            }
            onActivatePane={(paneId) =>
              dispatchStage({ kind: "activate_pane", paneId })
            }
            onResizeSplit={(splitId, ratio) =>
              dispatchStage({ kind: "set_split_ratio", splitId, ratio })
            }
            onSplitPane={(paneId, axis, source) =>
              dispatchStage({
                kind: "split_pane",
                targetPaneId: paneId,
                axis,
                newSource: source,
                newPaneId: `p-${Date.now()}`,
                splitId: `s-${Date.now()}`,
              })
            }
            onClosePane={(paneId) =>
              dispatchStage({ kind: "close_pane", paneId })
            }
            onSetSource={(paneId, source) =>
              dispatchStage({ kind: "set_pane_source", paneId, source })
            }
          />
        </div>
      </div>
    </SWRConfig>
  );
}
