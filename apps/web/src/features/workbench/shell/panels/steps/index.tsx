import { ListTree } from "lucide-react";

import type { PanelModule } from "../panel-module";

import { StepsPanel } from "./StepsPanel";

/** Steps (§4 F8, §7.5): the outline, Needs attention and the output index. */
export const stepsPanel: PanelModule = {
  titleKey: "panel.steps",
  icon: ListTree,
  Body: StepsPanel,
  // "⚠ n": the Needs attention rows.
  badge: ({ attention }) =>
    attention ? { kind: "count", count: attention } : null,
};
