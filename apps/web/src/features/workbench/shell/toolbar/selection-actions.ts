import { selectionMenuIds } from "../canvas-menu/CanvasContextMenu";
import type { CommandId } from "../commands/registry";
import type { WorkbenchCommands } from "../commands/useWorkbenchCommands";

const QUICK_ACTIONS: readonly CommandId[] = [
  "step.editArea",
  "canvas.addNextStep",
  "run.selected",
  "canvas.openLarge",
  "canvas.editConnection",
];

/** The dock and the compact bar offer the same subset of the context menu. */
export function selectionBarLayout(commands: WorkbenchCommands) {
  const { cardCount, pipeCount } = commands.context.selection;
  const ids = selectionMenuIds(commands);
  const primary = QUICK_ACTIONS.filter((id) => ids.includes(id));
  // Notes and multi-selections without a runnable step still have a useful action.
  if (!primary.length && ids.includes("canvas.show"))
    primary.push("canvas.show");
  return {
    count: cardCount + pipeCount,
    primary,
    more: ids.filter((id) => !primary.includes(id)),
  };
}
