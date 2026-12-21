import type { LucideIcon } from "lucide-react";

import type { MessageKey } from "@/lib/i18n";

/**
 * Where a command can show (§6.2). Later slices add their own surfaces (the
 * project bar, the activity bar, panel rows, Review).
 */
export type CommandSurface =
  /** The canvas dock with nothing selected (wide), or the compact Add sheet. */
  | "dock"
  /** The dock's selection section (wide), or the selection action bar (compact). */
  | "sel"
  /** The canvas context menu, or the action sheet on touch. */
  | "ctx"
  /** The Help menu. */
  | "help"
  /** A keyboard shortcut only. */
  | "kbd";

/** The heading a command sits under in the shortcuts dialog. */
export type CommandGroup =
  "canvas" | "selection" | "run" | "graph" | "panels" | "review" | "help";

/**
 * A key chord. `code` (a physical key, `KeyboardEvent.code`) is used for Alt
 * chords and digits, so a macOS Option character or a Shift symbol never
 * changes what the chord means; `key` for everything else.
 */
export interface Shortcut {
  readonly key?: string;
  readonly code?: string;
  /** ⌘ on macOS, Ctrl elsewhere. */
  readonly mod?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  /** Other keys that do the same, e.g. "=" for "+". Listed in shortcut help. */
  readonly alsoKeys?: readonly string[];
}

/** One command, as the registry holds it (§6.1). */
export interface CommandSpec<Id extends string = string> {
  readonly id: Id;
  readonly labelKey: MessageKey;
  readonly icon: LucideIcon;
  readonly shortcut?: Shortcut;
  readonly surfaces: readonly CommandSurface[];
  readonly group: CommandGroup;
  /** A destructive command: red in menus. */
  readonly danger?: boolean;
}

/** Whether a command shows, whether it can run, and why not (§6.1 rule 3). */
export interface CommandState {
  readonly visible: boolean;
  readonly enabled: boolean;
  /** Why it is disabled, from the catalog. */
  readonly reasonKey?: MessageKey;
  /**
   * Why it is disabled, as an older model already words it (the grouping and
   * paste-settings checks). Used when there is no `reasonKey`.
   */
  readonly reasonText?: string;
  /** A label that replaces the spec's, e.g. "Run 2 steps". */
  readonly label?: string;
}
