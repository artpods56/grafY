import { CornerDownRight, CornerUpLeft, Layers, Save } from "lucide-react";

import type { CommandSpec } from "../types";

/** Moving between a call step and the Graph it calls (§6.2 Graph). */
export const graphCommands = [
  {
    // Opens the Graph menu in the project bar.
    id: "graph.switch",
    labelKey: "graph.switch",
    icon: Layers,
    shortcut: { code: "KeyG", alt: true },
    surfaces: ["kbd"],
    group: "graph",
  },
  {
    id: "graph.openCall",
    labelKey: "graph.openCall",
    icon: CornerDownRight,
    surfaces: ["sel", "ctx"],
    group: "graph",
  },
  {
    id: "graph.back",
    labelKey: "graph.back",
    icon: CornerUpLeft,
    surfaces: ["sel", "ctx"],
    group: "graph",
  },
  {
    // Saves an unsaved draft now; hidden on a saved Project.
    id: "project.save",
    labelKey: "project.menu.saveNow",
    icon: Save,
    shortcut: { key: "s", mod: true },
    surfaces: ["kbd"],
    group: "graph",
  },
] as const satisfies readonly CommandSpec[];
