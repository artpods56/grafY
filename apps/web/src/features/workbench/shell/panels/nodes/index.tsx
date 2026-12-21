import { lazy } from "react";
import { Blocks } from "lucide-react";

import type { PanelModule } from "../panel-module";

/** Nodes: the catalog by area and Task, to add from or drag onto the canvas. */
export const nodesPanel: PanelModule = {
  titleKey: "panel.nodes",
  icon: Blocks,
  Body: lazy(() =>
    import("./NodesPanel").then(({ NodesPanel }) => ({ default: NodesPanel })),
  ),
};
