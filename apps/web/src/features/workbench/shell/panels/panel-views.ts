import { filesPanel } from "./files";
import { nodesPanel } from "./nodes";
import type { PanelModule } from "./panel-module";
import { runsPanel } from "./runs";
import { stepsPanel } from "./steps";

/** The Project frame's panels (§4 F5), in activity-bar order. */
export const PANEL_VIEWS = ["files", "nodes", "steps", "runs"] as const;
export type PanelView = (typeof PANEL_VIEWS)[number];

export const DEFAULT_PANEL_VIEW: PanelView = "files";

/** A stored or requested view; anything else (an old "artifacts") reads as the default. */
export function parsePanelView(value: unknown): PanelView {
  return PANEL_VIEWS.find((view) => view === value) ?? DEFAULT_PANEL_VIEW;
}

export const PANEL_MODULES: Readonly<Record<PanelView, PanelModule>> = {
  files: filesPanel,
  nodes: nodesPanel,
  steps: stepsPanel,
  runs: runsPanel,
};
