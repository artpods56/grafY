import { act } from "react";

/** Exercise the same window boundary as the canvas without mounting its store. */
export function canvasKeysReachingWindow(control: HTMLElement) {
  const keys: string[] = [];
  const listener = (event: KeyboardEvent) => keys.push(event.key);
  window.addEventListener("keydown", listener);
  try {
    act(() => {
      control.focus();
      for (const key of ["Delete", "Backspace", "f", "a", "n"]) {
        control.dispatchEvent(
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
          }),
        );
      }
    });
  } finally {
    window.removeEventListener("keydown", listener);
  }
  return keys;
}
