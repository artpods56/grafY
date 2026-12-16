"use client";

import { createContext, useContext } from "react";
import type { components } from "@/lib/api/generated/grafy";

export type ViewSessionPane =
  components["schemas"]["ViewSessionResponse"]["panes"][number] & {
    readonly session_id: string;
    readonly revision: number;
  };

const PaneContext = createContext<ViewSessionPane | null>(null);
export const ViewSessionPaneProvider = PaneContext.Provider;
export function useViewSessionPane(): ViewSessionPane | null {
  return useContext(PaneContext);
}
