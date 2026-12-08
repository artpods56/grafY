import { Blocks } from "lucide-react";

import type { PanelModule } from "../panel-module";

import { NodesPanel } from "./NodesPanel";

/** Nodes: the catalog by area and Task, to add from or drag onto the canvas. */
export const nodesPanel: PanelModule = {
  titleKey: "panel.nodes",
  icon: Blocks,
  Body: NodesPanel,
};
