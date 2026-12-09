import { describe, expect, it } from "vitest";

import {
  SETTINGS_SECTIONS,
  parseSettingsSection,
  settingsSectionFromHash,
  visibleSettingsSections,
  withSettingsParam,
  workspaceProjectsPath,
} from "./settings-sections";

describe("settings sections", () => {
  it("names the overlay's sections in nav order", () => {
    expect(SETTINGS_SECTIONS).toEqual([
      "general",
      "members",
      "teams",
      "invitations",
      "keys",
      "packs",
      "tokens",
      "mcp",
    ]);
  });

  it("maps the old Settings page's fragments to sections", () => {
    expect(settingsSectionFromHash("#credentials")).toBe("keys");
    expect(settingsSectionFromHash("#tool-packs")).toBe("packs");
    expect(settingsSectionFromHash("#access-tokens")).toBe("tokens");
    expect(settingsSectionFromHash("#members")).toBe("members");
    expect(settingsSectionFromHash("#general")).toBe("general");
    expect(settingsSectionFromHash("")).toBe("general");
    expect(settingsSectionFromHash("#nowhere")).toBe("general");
  });

  it("reads an absent param as closed and an unknown one as general", () => {
    expect(parseSettingsSection(null)).toBeNull();
    expect(parseSettingsSection("")).toBeNull();
    expect(parseSettingsSection("keys")).toBe("keys");
    expect(parseSettingsSection("credentials")).toBe("general");
  });

  it("shows Members only in a shared workspace", () => {
    expect(visibleSettingsSections({ kind: "personal" })).not.toContain(
      "members",
    );
    expect(visibleSettingsSections({ kind: "shared" })).toContain("members");
  });

  it("builds same-origin links that keep the params it does not own", () => {
    expect(workspaceProjectsPath("my team")).toBe(
      "/workspaces/my%20team/projects",
    );
    expect(withSettingsParam("/workspaces/a/projects", "general")).toBe(
      "/workspaces/a/projects?settings=general",
    );
    expect(
      withSettingsParam(
        "https://grafy.example/workspaces/a/projects/p?graph=g&settings=packs#x",
        "keys",
      ),
    ).toBe("/workspaces/a/projects/p?graph=g&settings=keys#x");
  });
});
