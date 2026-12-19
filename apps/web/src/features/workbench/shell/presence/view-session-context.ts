import { createContext } from "react";
import type { ViewSnapshot } from "@/lib/api/contract";

export const StageObservation = createContext<{
  snapshot: ViewSnapshot;
  following: boolean;
  /** The followed participant's colour, for the Stage's frame while following. */
  color?: string;
} | null>(null);
