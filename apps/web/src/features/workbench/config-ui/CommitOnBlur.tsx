"use client";

import * as React from "react";

const NON_TEXT_INPUT_TYPES = new Set([
  "button",
  "checkbox",
  "color",
  "file",
  "radio",
  "range",
  "reset",
  "submit",
]);

function isTextEntry(element: Element | null): boolean {
  if (element instanceof HTMLTextAreaElement) return true;
  if (element instanceof HTMLInputElement) {
    return !NON_TEXT_INPUT_TYPES.has(element.type);
  }
  return false;
}

type Pending = { readonly value: unknown };

export const ConfigDraftTrackerContext = React.createContext<
  ((id: string, dirty: boolean) => void) | null
>(null);

/** Tell the tracker above about words that are not in the document yet. */
export function useReportDraft(dirty: boolean): void {
  const reportDraft = React.useContext(ConfigDraftTrackerContext);
  const id = React.useId();
  React.useLayoutEffect(() => {
    if (!dirty || !reportDraft) return;
    reportDraft(id, true);
    return () => reportDraft(id, false);
  }, [dirty, id, reportDraft]);
}

/**
 * Holds a config field's typed edits until the person leaves the field.
 *
 * Every config change is a graph document command, so passing keystrokes
 * straight through saves the graph once per letter. While a text box inside
 * this field has focus, a change only updates what the field shows; it is
 * committed on blur, on Enter in a single-line input, or on unmount. Changes
 * from anything else (a select, switch, slider, button) commit at once.
 */
export function CommitOnBlur({
  value,
  onChange,
  children,
}: {
  value: unknown;
  onChange: ((value: unknown) => void) | undefined;
  children: (
    value: unknown,
    onChange: (value: unknown) => void,
  ) => React.ReactNode;
}) {
  const containerRef = React.useRef<HTMLDivElement>(null);
  const pendingRef = React.useRef<Pending | null>(null);
  const [pending, setPending] = React.useState<Pending | null>(null);
  useReportDraft(pending !== null);

  const onChangeRef = React.useRef(onChange);
  React.useEffect(() => {
    onChangeRef.current = onChange;
  });

  const commit = React.useCallback(() => {
    const held = pendingRef.current;
    if (held === null) return;
    pendingRef.current = null;
    setPending(null);
    onChangeRef.current?.(held.value);
  }, []);

  // Leaving the canvas or closing the pane mid-edit still saves the edit.
  React.useEffect(() => commit, [commit]);

  const change = React.useCallback((next: unknown) => {
    const active = document.activeElement;
    const typing =
      isTextEntry(active) && Boolean(containerRef.current?.contains(active));
    if (!typing) {
      pendingRef.current = null;
      setPending(null);
      onChangeRef.current?.(next);
      return;
    }
    const held = { value: next };
    pendingRef.current = held;
    setPending(held);
  }, []);

  return (
    <div
      ref={containerRef}
      style={{ display: "contents" }}
      onBlur={(event) => {
        if (isTextEntry(event.target)) commit();
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          commit();
        }
      }}
    >
      {
        // `change` reads its refs only when a control's event calls it.
        // eslint-disable-next-line react-hooks/refs
        children(pending === null ? value : pending.value, change)
      }
    </div>
  );
}
