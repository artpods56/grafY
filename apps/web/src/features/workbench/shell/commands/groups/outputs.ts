import { ListX, SquarePlus } from "lucide-react";

import type { CommandSpec } from "../types";

/**
 * A step's stored outputs (§6.2, §7.5): the Steps panel's output rows and
 * Needs attention. Download and Save to Library stay in the selection group,
 * where the card ⋯ already offers them; the output rows run the same ids.
 * Show on canvas is `canvas.show` (Shift+2), which a Steps row targets.
 */
export const outputCommands = [
  {
    // An output row's primary action until Review arrives (14a). Same handler
    // as the Files panel's `files.place` (12a), under its own id.
    id: "output.place",
    labelKey: "steps.action.place",
    icon: SquarePlus,
    surfaces: [],
    group: "selection",
  },
  {
    // Steps › Needs attention on `items_failed` (§9.5): one page off the list
    // card and its origin.
    id: "output.removeFromList",
    labelKey: "steps.action.removeFromList",
    icon: ListX,
    surfaces: [],
    group: "selection",
  },
] as const satisfies readonly CommandSpec[];
