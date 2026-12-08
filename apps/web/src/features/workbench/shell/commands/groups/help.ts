import { Keyboard, Settings } from "lucide-react";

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
  {
    // ⌘, toggles the Settings overlay over the Project (15b); the activity
    // bar's ⚙ and the project sheet open it directly.
    id: "app.settings",
    labelKey: "settings.open",
    icon: Settings,
    shortcut: { key: ",", mod: true },
    surfaces: ["kbd"],
    group: "help",
  },
] as const satisfies readonly CommandSpec[];
