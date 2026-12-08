import { vi } from "vitest";

import type { CommandContext } from "../commands/command-state";
import {
  buildCommands,
  type CommandHandlers,
  type WorkbenchCommands,
} from "../commands/useWorkbenchCommands";

/** Commands for a compact surface test, with every handler a spy. */
export function spyCommands(context: CommandContext): {
  commands: WorkbenchCommands;
  handlers: Record<string, ReturnType<typeof vi.fn>>;
} {
  const handlers: Record<string, ReturnType<typeof vi.fn>> = {};
  const spy = new Proxy(handlers, {
    get: (target, key: string) => (target[key] ??= vi.fn()),
  }) as CommandHandlers;
  return { commands: buildCommands(context, spy), handlers };
}

/** The accessible names of the buttons inside `root`, in order. */
export function buttonNames(root: ParentNode): string[] {
  return Array.from(root.querySelectorAll("button")).map(
    (button) =>
      button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
  );
}
