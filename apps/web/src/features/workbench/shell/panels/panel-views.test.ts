import { describe, expect, it } from "vitest";

import {
  DEFAULT_PANEL_VIEW,
  PANEL_MODULES,
  PANEL_VIEWS,
  parsePanelView,
} from "./panel-views";

describe("panel views", () => {
  it("is the fixed union Files, Nodes, Steps, Runs", () => {
    expect(PANEL_VIEWS).toEqual(["files", "nodes", "steps", "runs"]);
    expect(DEFAULT_PANEL_VIEW).toBe("files");
  });

  it("reads an unknown stored value as the default", () => {
    expect(parsePanelView("steps")).toBe("steps");
    expect(parsePanelView("artifacts")).toBe("files");
    expect(parsePanelView("generated")).toBe("files");
    expect(parsePanelView(null)).toBe("files");
  });

  it("names every view and reads the Runs badge from its module", () => {
    expect(PANEL_MODULES.files.titleKey).toBe("panel.files");
    expect(PANEL_MODULES.steps.titleKey).toBe("panel.steps");
    expect(PANEL_MODULES.runs.titleKey).toBe("panel.runs");
    expect(PANEL_MODULES.runs.badge?.({ running: true })).toEqual({
      kind: "ring",
    });
    expect(PANEL_MODULES.runs.badge?.({ running: false })).toBeNull();
  });
});
