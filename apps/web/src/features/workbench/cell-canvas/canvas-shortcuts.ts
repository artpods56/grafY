import type { KeyboardEvent } from "react";

const canvasKeys = new Set(["a", "u", "n", "v", "h", "r", "c", "g"]);
const zoomKeys = new Set(["+", "=", "-", "_", "−"]);

function isCanvasShortcut(event: KeyboardEvent): boolean {
  const { key, code, ctrlKey, metaKey, altKey, shiftKey } = event;
  if (key === "Delete" || key === "Backspace") return true;
  const letter = key.toLowerCase();
  if (ctrlKey || metaKey) {
    if (shiftKey) return false;
    if (altKey) return code === "KeyC" || code === "KeyV";
    return letter === "a" || letter === "d";
  }
  if (key === " ") return true;
  if (altKey) return false;
  if (letter === "f" || zoomKeys.has(key)) return true;
  if (!shiftKey) return canvasKeys.has(letter);
  return (
    ["a", "g", "t"].includes(letter) ||
    ["Digit0", "Digit1", "Digit2"].includes(code)
  );
}

/** Leave Escape, navigation and Review keys to the separator's owner. */
export function stopCanvasShortcut(event: KeyboardEvent) {
  if (isCanvasShortcut(event)) event.stopPropagation();
}
