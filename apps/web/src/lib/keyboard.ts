/** Some IMEs report the final candidate key as 229 after compositionend. */
export function isComposingKeyEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

const SHORTCUT_POPUPS =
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

/** An open popup owns save keys even when focus stays on its trigger. */
export function isSaveShortcutTarget(
  target: EventTarget | null,
  allowTextInput: boolean,
): boolean {
  return (
    isShortcutTarget(target, allowTextInput) &&
    !document.querySelector(
      `:is(${SHORTCUT_POPUPS}, [role="listbox"][data-open]):not([hidden], [aria-hidden="true"])`,
    )
  );
}

/** Ctrl/Cmd+Enter can save a draft from its text inputs. */
export function isEditorSaveShortcut(event: KeyboardEvent): boolean {
  return (
    event.key === "Enter" &&
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.defaultPrevented &&
    !isComposingKeyEvent(event) &&
    isSaveShortcutTarget(event.target, true)
  );
}
