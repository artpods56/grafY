import { canvasCommands } from "./groups/canvas";
import { fileCommands } from "./groups/files";
import { graphCommands } from "./groups/graph";
import { helpCommands } from "./groups/help";
import { outputCommands } from "./groups/outputs";
import { panelCommands } from "./groups/panels";
import { reviewCommands } from "./groups/review";
import { runCommands } from "./groups/run";
import { selectionCommands } from "./groups/selection";
import type { CommandSpec, CommandSurface } from "./types";

/**
 * The one list of Workbench commands (§6.1). Each group lives in its own
 * module so parallel slices add a group with one import here (run.ts in 08,
 * outputs.ts in 11, files.ts in 12a, review.ts in 14a) and never edit the
 * same file.
 */
const ALL_COMMANDS = [
  ...canvasCommands,
  ...selectionCommands,
  ...runCommands,
  ...outputCommands,
  ...fileCommands,
  ...graphCommands,
  ...panelCommands,
  ...reviewCommands,
  ...helpCommands,
] as const;

export type CommandId = (typeof ALL_COMMANDS)[number]["id"];

export const COMMANDS: readonly CommandSpec<CommandId>[] = ALL_COMMANDS;

const BY_ID = new Map<string, CommandSpec<CommandId>>(
  COMMANDS.map((spec) => [spec.id, spec]),
);

/** The spec for `id`. Every id the type names is in the registry. */
export function commandSpec(id: CommandId): CommandSpec<CommandId> {
  const spec = BY_ID.get(id);
  if (!spec) throw new Error(`Unknown command ${id}`);
  return spec;
}

/** Whether `id` names a registered command (a layout may name one a later slice adds). */
export function isCommandId(id: string): id is CommandId {
  return BY_ID.has(id);
}

/** The commands that show on `surface`, in registry order. */
export function commandsOn(
  surface: CommandSurface,
): readonly CommandSpec<CommandId>[] {
  return COMMANDS.filter((spec) => spec.surfaces.includes(surface));
}
