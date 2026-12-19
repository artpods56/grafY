"use client";

import { createContext, useContext } from "react";
import type { ViewSnapshot } from "@/lib/api/contract";

export type ViewSessionPane = ViewSnapshot["panes"][number] & {
  readonly session_id: string;
  readonly revision: number;
};

const PaneContext = createContext<ViewSessionPane | null>(null);
export const ViewSessionPaneProvider = PaneContext.Provider;
export function useViewSessionPane(): ViewSessionPane | null {
  return useContext(PaneContext);
}
