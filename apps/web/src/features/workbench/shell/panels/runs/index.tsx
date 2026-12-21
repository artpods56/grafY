import { lazy } from "react";
import { History } from "lucide-react";

import type { PanelModule } from "../panel-module";

/** Runs (§4 F9, §7.3): the Project's executions list. */
export const runsPanel: PanelModule = {
  titleKey: "panel.runs",
  icon: History,
  Body: lazy(() =>
    import("./RunsPanel").then(({ RunsPanel }) => ({ default: RunsPanel })),
  ),
  badge: ({ running }) => (running ? { kind: "ring" } : null),
};
