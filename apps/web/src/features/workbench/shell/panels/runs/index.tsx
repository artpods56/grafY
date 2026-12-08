import { History } from "lucide-react";

import type { PanelModule } from "../panel-module";

import { RunsPanel } from "./RunsPanel";

/** Runs (§4 F9, §7.3): the Project's executions list. */
export const runsPanel: PanelModule = {
  titleKey: "panel.runs",
  icon: History,
  Body: RunsPanel,
  badge: ({ running }) => (running ? { kind: "ring" } : null),
};
