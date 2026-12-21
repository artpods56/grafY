"use client";

import * as React from "react";

/** Card event handlers keep their identity and read the last committed canvas. */
export function useCanvasCallback<Args extends unknown[], Result>(
  handler: (...args: Args) => Result,
): (...args: Args) => Result {
  const liveRef = React.useRef(handler);
  React.useLayoutEffect(() => {
    liveRef.current = handler;
  });
  return React.useCallback((...args: Args) => liveRef.current(...args), []);
}
