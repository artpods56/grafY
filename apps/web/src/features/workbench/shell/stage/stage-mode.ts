"use client";

import * as React from "react";

/** Presentation only. Permission to submit reviews is checked independently. */
export const StageModeContext = React.createContext<"edit" | "use">("edit");

export function useStageMode() {
  return React.useContext(StageModeContext);
}
