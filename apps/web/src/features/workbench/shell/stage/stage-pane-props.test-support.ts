import type { StageFlowPaneContext } from "./StageFlowPane";
import type {
  StagePaneActions,
  StagePaneData,
  StagePaneState,
} from "./stage-pane-context";

/** Splits one fixture into the props `StagePaneProvider` takes. */
export function stagePaneProps(data: StagePaneData): {
  readonly state: StagePaneState;
  readonly actions: StagePaneActions;
  readonly flowContext: StageFlowPaneContext | undefined;
} {
  const {
    flowContext,
    onUpdateLiveToolSource,
    onConfigChange,
    onConfigPatch,
    onRunNode,
    cancelForNode,
    onShowOnCanvas,
    onOpenDecisionQueue,
    onStartTableReview,
    onSplitBeside,
    onAdoptPaneArtifact,
    onReplaceCardArtifact,
    onPickServiceEngine,
    onSetPaneFilters,
    onSetPaneColumns,
    ...state
  } = data;
  // `satisfies` fails to compile when a new action is missing here.
  const actions = {
    onUpdateLiveToolSource,
    onConfigChange,
    onConfigPatch,
    onRunNode,
    cancelForNode,
    onShowOnCanvas,
    onOpenDecisionQueue,
    onStartTableReview,
    onSplitBeside,
    onAdoptPaneArtifact,
    onReplaceCardArtifact,
    onPickServiceEngine,
    onSetPaneFilters,
    onSetPaneColumns,
  } satisfies Record<keyof StagePaneActions, unknown>;
  return { state, actions, flowContext };
}
