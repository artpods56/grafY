"use client";

import { samePaneSource } from "./PaneSourcePicker";
import { StageHost, type StageHostProps } from "./StageHost";
import { StagePaneHost, type StagePaneHostProps } from "./StagePaneHost";
import { CHOOSER_TITLE } from "./stage-pane-title";

type CanvasStageProps = Pick<
  StageHostProps,
  | "view"
  | "compact"
  | "banners"
  | "highlightedPaneId"
  | "onMovePane"
  | "onCloseStage"
  | "onActivatePane"
  | "onResizeSplit"
> &
  Pick<
    StagePaneHostProps,
    | "options"
    | "openSources"
    | "onSplit"
    | "onClosePane"
    | "onToggleMaximize"
    | "onSetSource"
  >;

/** The regular split view, loaded together with its pane renderers on first use. */
export function CanvasStage({
  options,
  openSources,
  onSplit,
  onClosePane,
  onToggleMaximize,
  onSetSource,
  ...host
}: CanvasStageProps) {
  return (
    <StageHost
      {...host}
      onToggleMaximize={onToggleMaximize}
      paneLabel={(pane, index) =>
        pane.source.kind === "chooser"
          ? CHOOSER_TITLE
          : (options.find((option) =>
              samePaneSource(option.source, pane.source),
            )?.label ?? `Pane ${index + 1}`)
      }
      renderPane={(pane, meta) => (
        <StagePaneHost
          pane={pane}
          meta={meta}
          options={options}
          openSources={openSources}
          onSplit={onSplit}
          onClosePane={onClosePane}
          onToggleMaximize={onToggleMaximize}
          onSetSource={onSetSource}
        />
      )}
    />
  );
}
