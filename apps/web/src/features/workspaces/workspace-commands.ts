"use client";

import * as React from "react";

/**
 * The Workspace pages' keyboard commands (W1): ⌘, (Ctrl+, off a Mac) toggles
 * Settings. Alt+Shift+F (Send feedback) is the feedback provider's own. Inside
 * a Project the shell's keymap owns its keys (slice 15b adds ⌘, there), so the
 * layout installs these only on Workspace pages.
 */
export type WorkspaceCommandId = "settings.toggle";

export type WorkspaceKeyEvent = Pick<
  KeyboardEvent,
  "key" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey" | "repeat"
> & { target: EventTarget | null };

const EDITABLE =
  "input, textarea, select, [contenteditable=''], [contenteditable='true']";

/** Where a shortcut must not fire (§6.1): a field, or a dialog other than Settings. */
export function isShortcutBlockedTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as Element).closest !== "function") {
    return false;
  }
  const element = target as Element;
  if (element.closest(EDITABLE)) return true;
  const dialog = element.closest("[role='dialog'], [role='alertdialog']");
  return dialog !== null && !dialog.closest("[data-settings-overlay]");
}

/** The command a key press asks for, if any. Pure. */
export function workspaceCommandForKey(
  event: WorkspaceKeyEvent,
): WorkspaceCommandId | null {
  if (event.repeat || event.altKey || event.shiftKey) return null;
  if (!(event.metaKey || event.ctrlKey) || event.key !== ",") return null;
  if (isShortcutBlockedTarget(event.target)) return null;
  return "settings.toggle";
}

/** Installs the Workspace commands on `window` while `enabled`. */
export function useWorkspaceCommands({
  enabled,
  toggleSettings,
}: {
  enabled: boolean;
  toggleSettings: () => void;
}): void {
  const toggleRef = React.useRef(toggleSettings);
  React.useEffect(() => {
    toggleRef.current = toggleSettings;
  });
  React.useEffect(() => {
    if (!enabled) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      const command = workspaceCommandForKey(event);
      if (command !== "settings.toggle") return;
      event.preventDefault();
      toggleRef.current();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [enabled]);
}
