import { CornerDownRight, CornerUpLeft } from "lucide-react";

import type { CommandSpec } from "../types";

/** Moving between a call step and the Graph it calls (§6.2 Graph). */
export const graphCommands = [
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
] as const satisfies readonly CommandSpec[];
