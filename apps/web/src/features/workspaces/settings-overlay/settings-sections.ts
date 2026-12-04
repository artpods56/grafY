import {
  SETTINGS_SECTIONS,
  type SettingsSectionId,
} from "@/features/workbench/routes";

/**
 * The Settings overlay's sections and the URL helpers that reach them
 * (`?settings=`, §2.3). The section ids and the path helpers live in the
 * workbench route table, so the shell builds the same links; they are
 * re-exported here for the overlay's own modules.
 */
export {
  SETTINGS_PARAM,
  SETTINGS_SECTIONS,
  isSettingsSection,
  parseSettingsSection,
  withSettingsParam,
  workspaceProjectsPath,
  type SettingsSectionId,
} from "@/features/workbench/routes";

/** One-shot companion of `settings=keys`: opens "Add key" with this preset chosen. */
export const PROVIDER_PARAM = "provider";

/** The old Settings page's fragment ids, mapped to the overlay's sections. */
const LEGACY_HASH_SECTIONS: Readonly<Record<string, SettingsSectionId>> = {
  credentials: "keys",
  "tool-packs": "packs",
  "access-tokens": "tokens",
  members: "members",
  general: "general",
};

/** `#credentials` → `keys`; anything else (or no hash) → `general`. */
export function settingsSectionFromHash(hash: string): SettingsSectionId {
  const id = hash.startsWith("#") ? hash.slice(1) : hash;
  return LEGACY_HASH_SECTIONS[decodeURIComponent(id)] ?? "general";
}

/** The sections a Workspace shows: Members only in a shared one. */
export function visibleSettingsSections(workspace: {
  kind: string;
}): readonly SettingsSectionId[] {
  return SETTINGS_SECTIONS.filter(
    (section) => section !== "members" || workspace.kind === "shared",
  );
}
