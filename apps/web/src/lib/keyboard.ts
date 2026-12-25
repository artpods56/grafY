/** Some IMEs report the final candidate key as 229 after compositionend. */
export function isComposingKeyEvent(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

const DIALOG = 'dialog[open], [role="dialog"]';
const SHORTCUT_POPUPS = `${DIALOG}, [role="alertdialog"], [role="menu"]`;

/**
 * A draft can own its save shortcut inside its own dialog. Nested controls
 * and other dialogs keep their keys.
 */
export function isShortcutTarget(
  target: EventTarget | null,
  allowTextInput = false,
  editorDialog: Element | null = null,
): boolean {
  if (typeof HTMLElement === "undefined") return true;
  if (!(target instanceof HTMLElement)) return true;
  if (target.isContentEditable) return false;
  if (!allowTextInput && target.closest("input, textarea")) return false;
  const excluded = target.closest(
    `select, [contenteditable]:not([contenteditable="false"]), [role="combobox"], [role="listbox"], [role="option"], [role="menuitem"], [popover], ${SHORTCUT_POPUPS}`,
  );
  // Outside a dialog both are null. A nearer control still owns its keys.
  return excluded === editorDialog;
}

/** An open popup owns save keys even when focus stays on its trigger. */
export function isSaveShortcutTarget(
  target: EventTarget | null,
  allowTextInput: boolean,
  editorDialog: Element | null = null,
): boolean {
  if (!isShortcutTarget(target, allowTextInput, editorDialog)) return false;
  // A notice toast is a non-modal dialog: it is not open over anything.
  const popups = document.querySelectorAll(
    `:is(${SHORTCUT_POPUPS}, [role="listbox"][data-open]):not([hidden], [aria-hidden="true"], [aria-modal="false"])`,
  );
  for (const popup of popups) {
    if (popup !== editorDialog) return false;
  }
  return true;
}

/** Ctrl/Cmd+Enter can save a draft from its text inputs. */
export function isEditorSaveShortcut(
  event: KeyboardEvent,
  editor: HTMLElement,
): boolean {
  return (
    event.key === "Enter" &&
    (event.metaKey || event.ctrlKey) &&
    !event.altKey &&
    !event.defaultPrevented &&
    !isComposingKeyEvent(event) &&
    event.target instanceof HTMLElement &&
    editor.contains(event.target) &&
    isSaveShortcutTarget(event.target, true, editor.closest(DIALOG))
  );
}
