import { describe, expect, it } from "vitest";

import {
  SETTINGS_SECTIONS,
  isSupportedWorkbenchProjectRoute,
  parseSettingsSection,
  projectReviewHref,
  settingsSectionOfLink,
  withSettingsParam,
  workbenchProjectPath,
  workspaceFeedbackReportsPath,
  workspaceProjectsPath,
} from "./routes";

describe("projectReviewHref", () => {
  it("names the Graph, the step, its output and the 1-based item", () => {
    expect(
      projectReviewHref("team one", "p1", {
        graphId: "g1",
        nodeId: "read",
        port: "text",
        item: 57,
      }),
    ).toBe(
      `${workbenchProjectPath("team one", "p1")}?graph=g1&review=read&output=text&item=57`,
    );
  });

  it("opens at item 1 without a Graph or with a bad item", () => {
    expect(
      projectReviewHref("t", "p1", { nodeId: "n", port: "out", item: 0 }),
    ).toBe("/workspaces/t/projects/p1?review=n&output=out&item=1");
    expect(projectReviewHref("t", "p1", { nodeId: "n", port: "out" })).toBe(
      "/workspaces/t/projects/p1?review=n&output=out&item=1",
    );
  });
});

const PROJECT =
  "/workspaces/my%20team/projects/7b0c3c8e-6f59-4b1e-9a51-2f3c1d1e0a11";

describe("workbench routes", () => {
  it("builds Workspace and Project paths with the slug encoded", () => {
    expect(workspaceProjectsPath("my team")).toBe(
      "/workspaces/my%20team/projects",
    );
    expect(
      workbenchProjectPath("my team", "7b0c3c8e-6f59-4b1e-9a51-2f3c1d1e0a11"),
    ).toBe(PROJECT);
    expect(isSupportedWorkbenchProjectRoute("a", "new")).toBe(true);
    expect(isSupportedWorkbenchProjectRoute("a", "nope")).toBe(false);
  });

  it("hosts the operator Feedback reports inbox in a Workspace's frame", () => {
    expect(workspaceFeedbackReportsPath("my team")).toBe(
      "/workspaces/my%20team/admin/feedback",
    );
  });

  it("names the Settings sections and reads an unknown one as general", () => {
    expect(SETTINGS_SECTIONS).toContain("keys");
    expect(SETTINGS_SECTIONS).toContain("packs");
    expect(parseSettingsSection(null)).toBeNull();
    expect(parseSettingsSection("packs")).toBe("packs");
    expect(parseSettingsSection("tool-packs")).toBe("general");
  });

  it("sets ?settings= and keeps every other param and the hash", () => {
    expect(withSettingsParam(PROJECT, "keys")).toBe(`${PROJECT}?settings=keys`);
    expect(
      withSettingsParam(
        `https://grafy.example${PROJECT}?graph=g&settings=packs#x`,
        "keys",
      ),
    ).toBe(`${PROJECT}?graph=g&settings=keys#x`);
  });

  it("reads a same-path settings link as the section it opens", () => {
    const current = `https://grafy.example${PROJECT}?graph=g`;
    expect(settingsSectionOfLink(`${PROJECT}?settings=keys`, current)).toBe(
      "keys",
    );
    expect(
      settingsSectionOfLink(
        `https://grafy.example${PROJECT}?settings=packs`,
        current,
      ),
    ).toBe("packs");
    expect(settingsSectionOfLink(PROJECT, current)).toBeNull();
    expect(
      settingsSectionOfLink(
        "/workspaces/my%20team/settings#credentials",
        current,
      ),
    ).toBeNull();
    expect(
      settingsSectionOfLink(
        `https://elsewhere.example${PROJECT}?settings=keys`,
        current,
      ),
    ).toBeNull();
  });
});
