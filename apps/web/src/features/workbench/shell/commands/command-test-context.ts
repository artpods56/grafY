import {
  classifySelection,
  type CommandContext,
  type SelectedCardFacts,
} from "./command-state";

/** One held card's facts for tests: a plain step unless overridden. */
export function cardFacts(
  overrides: Partial<SelectedCardFacts> = {},
): SelectedCardFacts {
  return {
    kind: "step",
    canDuplicate: true,
    hasPorts: true,
    hasOutput: true,
    needsEngine: false,
    downloadable: false,
    inLibrary: false,
    ...overrides,
  };
}

/** A command context for tests: an editable Graph with ten cards. */
export function testContext(
  cards: readonly SelectedCardFacts[] = [],
  overrides: Partial<Omit<CommandContext, "selection">> & {
    pipeCount?: number;
  } = {},
): CommandContext {
  const { pipeCount = 0, ...rest } = overrides;
  return {
    selection: classifySelection(cards, pipeCount),
    cardCount: 10,
    authoring: true,
    registryReady: true,
    canvasReady: true,
    running: false,
    runSelectedDisabled: false,
    run: {
      canStart: true,
      outOfDate: true,
      ownRunActive: false,
      reasonKey: null,
      selectedNeedsKey: false,
    },
    group: null,
    canTidySelection: cards.length > 1,
    canCleanUpCanvas: true,
    settings: null,
    canEditProject: true,
    selectedIsCall: false,
    canAddGisLayer: true,
    callerName: null,
    canSwitchGraph: true,
    devTools: false,
    canvasLab: false,
    projectSaved: true,
    canCopyLink: true,
    canManualSaveDraft: false,
    ...rest,
  };
}
