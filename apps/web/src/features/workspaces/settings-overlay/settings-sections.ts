import { hrefWithParams } from "@/lib/url/history-param";

/**
 * The Settings overlay's sections and the URL helpers that reach them
 * (`?settings=`, §2.3). Slice 15b moves `workspaceProjectsPath`,
 * `withSettingsParam` and `SETTINGS_SECTIONS` into `features/workbench/routes.ts`.
 */
export const SETTINGS_PARAM = "settings";
/** One-shot companion of `settings=keys`: opens "Add key" with this preset chosen. */
export const PROVIDER_PARAM = "provider";

export const SETTINGS_SECTIONS = [
  "general",
  "members",
  "teams",
  "invitations",
  "keys",
  "packs",
  "tokens",
] as const;

export type SettingsSectionId = (typeof SETTINGS_SECTIONS)[number];

export function isSettingsSection(value: string): value is SettingsSectionId {
  return (SETTINGS_SECTIONS as readonly string[]).includes(value);
}

/**
 * The section a `?settings=` value opens: `null` when the param is absent or
 * empty (Settings closed), `general` for a value it does not know (§2.3 rule 5).
 */
export function parseSettingsSection(
  raw: string | null | undefined,
): SettingsSectionId | null {
  if (!raw) return null;
  return isSettingsSection(raw) ? raw : "general";
}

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

export function workspaceProjectsPath(slug: string): string {
  return `/workspaces/${encodeURIComponent(slug)}/projects`;
}

/**
 * `href` (absolute, or a same-origin path) with `?settings={section}` set and
 * every other param kept. Returns a same-origin path.
 */
export function withSettingsParam(
  href: string,
  section: SettingsSectionId,
): string {
  const absolute = new URL(href, "http://grafy.invalid").href;
  return hrefWithParams(absolute, { [SETTINGS_PARAM]: section });
}
