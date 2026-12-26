import * as React from "react";

export interface InlineCardTextProps {
  /**
   * The card the canvas has open for typing. A card drawn on its own keeps the
   * state itself.
   */
  inlineEditingCardId?: string | null;
  onSetInlineEditingCardId?: (cardId: string | null) => void;
}

/** Whether a card's words are open for typing, and the field they are typed in. */
export function useInlineCardText(
  cardId: string,
  canWrite: boolean,
  { inlineEditingCardId, onSetInlineEditingCardId }: InlineCardTextProps,
) {
  const [localEditing, setLocalEditing] = React.useState(false);
  const controlled = onSetInlineEditingCardId !== undefined;
  const editing =
    canWrite && (controlled ? inlineEditingCardId === cardId : localEditing);
  const setEditing = (next: boolean) => {
    if (!controlled) setLocalEditing(next);
    else if (next) onSetInlineEditingCardId(cardId);
    else if (inlineEditingCardId === cardId) onSetInlineEditingCardId(null);
  };
  const editorRef = React.useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  React.useEffect(() => {
    if (!editing) return;
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(editor.value.length, editor.value.length);
  }, [editing]);
  return {
    editing,
    editorRef,
    open: () => {
      if (canWrite) setEditing(true);
    },
    close: () => setEditing(false),
  };
}

export function stopEditorEvent(event: React.SyntheticEvent): void {
  event.stopPropagation();
}

/** A press or a key in the field must not reach the canvas behind it. */
export const editorEvents = {
  onKeyUp: stopEditorEvent,
  onKeyPress: stopEditorEvent,
  onCopy: stopEditorEvent,
  onCut: stopEditorEvent,
  onPaste: stopEditorEvent,
  onDoubleClick: stopEditorEvent,
  onPointerDown: stopEditorEvent,
};
