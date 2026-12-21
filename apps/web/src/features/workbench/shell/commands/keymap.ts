import { t } from "@/lib/i18n";

import { COMMANDS, type CommandId } from "./registry";
import type { Shortcut } from "./types";

/** The parts of a key event the keymap reads. */
export interface KeyChord {
  readonly key: string;
  readonly code: string;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
}

/** Whether this machine names the command key ⌘ (macOS, iOS). */
export function isMacPlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  const platform =
    (navigator as Navigator & { userAgentData?: { platform?: string } })
      .userAgentData?.platform ?? navigator.platform;
  return /mac|iphone|ipad|ipod/i.test(platform ?? "");
}

export const SHORTCUT_POPUPS =
  'dialog[open], [role="dialog"], [role="alertdialog"], [role="menu"]';

/**
 * Mirrors the canvas guard. A draft can own its own save shortcut, but
 * menus, pickers and dialogs always keep their keys.
 */
export function isShortcutTarget(
  target: EventTarget | null,
  allowTextInput = false,
): boolean {
  if (typeof HTMLElement === "undefined") return true;
  if (!(target instanceof HTMLElement)) return true;
  if (target.isContentEditable) return false;
  if (!allowTextInput && target.closest("input, textarea")) return false;
  return !target.closest(
    `select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="listbox"], [role="option"], [role="menuitem"], [popover], ${SHORTCUT_POPUPS}`,
  );
}

/**
 * Inside the Settings overlay the shell claims ⌘, alone (it closes Settings,
 * §4 W6); every other key belongs to the overlay. Fields still keep it.
 */
export function isSettingsOverlayTarget(target: EventTarget | null): boolean {
  if (typeof HTMLElement === "undefined") return false;
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return false;
  if (target.closest('input, textarea, select, [contenteditable="true"]')) {
    return false;
  }
  return target.closest("[data-settings-overlay]") !== null;
}

function keyMatches(shortcut: Shortcut, chord: KeyChord): boolean {
  if (shortcut.code) return chord.code === shortcut.code;
  if (!shortcut.key) return false;
  const pressed = chord.key.length === 1 ? chord.key.toLowerCase() : chord.key;
  const keys = [shortcut.key, ...(shortcut.alsoKeys ?? [])];
  return keys.some(
    (key) => (key.length === 1 ? key.toLowerCase() : key) === pressed,
  );
}

/**
 * Whether `chord` presses `shortcut`. ⌘ means Ctrl on Windows and Linux. A
 * symbol key typed with Shift ("?", "+") does not require Shift in the spec,
 * so Shift only has to match for letters, digits by code and named keys.
 */
export function chordMatches(
  shortcut: Shortcut,
  chord: KeyChord,
  mac: boolean,
): boolean {
  const mod = mac ? chord.metaKey : chord.ctrlKey;
  const otherMod = mac ? chord.ctrlKey : chord.metaKey;
  if (Boolean(shortcut.mod) !== mod || otherMod) return false;
  if (Boolean(shortcut.alt) !== chord.altKey) return false;
  const symbol =
    !shortcut.code &&
    shortcut.key !== undefined &&
    shortcut.key.length === 1 &&
    !/[a-z0-9]/i.test(shortcut.key);
  if (!symbol && Boolean(shortcut.shift) !== chord.shiftKey) return false;
  return keyMatches(shortcut, chord);
}

/** The keys the canvas keeps for itself (core): never claimed here. */
const CORE_KEYS = new Set(["Escape", "Delete", "Backspace"]);

/** The commands a key press may run: those with a shortcut on the `kbd` surface. */
const KEYMAP = COMMANDS.filter(
  (spec) =>
    spec.shortcut &&
    spec.surfaces.includes("kbd") &&
    !CORE_KEYS.has(spec.shortcut.key ?? ""),
);

/** The command `chord` presses, if any. The guard is the caller's. */
export function commandForChord(
  chord: KeyChord,
  mac: boolean,
): CommandId | null {
  for (const spec of KEYMAP) {
    if (spec.shortcut && chordMatches(spec.shortcut, chord, mac)) {
      return spec.id;
    }
  }
  return null;
}

const NAMED_KEYS: Record<string, () => string> = {
  Delete: () => t("help.key.delete"),
  Escape: () => t("help.key.escape"),
  Enter: () => t("help.key.enter"),
};

/** A shortcut as people read it: "⌘D" on macOS, "Ctrl+D" elsewhere. */
export function formatShortcut(shortcut: Shortcut, mac: boolean): string {
  const parts: string[] = [];
  if (shortcut.mod) parts.push(mac ? "⌘" : t("help.key.ctrl"));
  if (shortcut.alt) parts.push(mac ? "⌥" : t("help.key.alt"));
  if (shortcut.shift) parts.push(mac ? "⇧" : t("help.key.shift"));
  let key: string;
  if (shortcut.code) {
    key =
      shortcut.code === "Backslash"
        ? "\\"
        : shortcut.code.replace(/^Key|^Digit/, "");
  } else {
    const raw = shortcut.key ?? "";
    key =
      raw === "Enter" && mac
        ? "↵"
        : (NAMED_KEYS[raw]?.() ?? (raw.length === 1 ? raw.toUpperCase() : raw));
    if (raw === "-") key = "−";
  }
  parts.push(key);
  return mac ? parts.join("") : parts.join("+");
}
