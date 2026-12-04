import { Keyboard } from "lucide-react";

import type { CommandSpec } from "../types";

/** Help (§6.2 App). Feedback and the Help menu itself arrive with the frame (06b). */
export const helpCommands = [
  {
    id: "app.help.shortcuts",
    labelKey: "help.shortcuts",
    icon: Keyboard,
    shortcut: { key: "?" },
    surfaces: ["help", "kbd"],
    group: "help",
  },
] as const satisfies readonly CommandSpec[];
