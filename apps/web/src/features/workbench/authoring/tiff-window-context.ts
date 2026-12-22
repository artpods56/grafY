import { createContext } from "react";
import type { ArtifactRef } from "@/lib/api/contract";
import type { TiffWindow } from "../artifacts/tiff-window";
import type { ScanSource } from "./tiff-window-commands";

export type AreaEditor = {
  source: ScanSource;
  input?: ArtifactRef;
  page: number;
  seed: TiffWindow | null;
  apply: (window: TiffWindow, whole: boolean) => void;
  cancel: () => void;
};
export type AreaEdit = {
  readonly label: string;
  readonly open: (page?: number) => void;
};
export type TiffWindowActions = {
  edit: ReadonlyMap<string, AreaEdit>;
  select?: (
    ref: ArtifactRef,
    cardId?: string,
    producer?: { nodeId: string; port: string },
    page?: number,
  ) => void;
  keep?: (
    from: {
      ref: ArtifactRef;
      cardId?: string;
      producer?: { nodeId: string; port: string };
    },
    window: TiffWindow,
    whole: boolean,
  ) => void;
  editor: AreaEditor | null;
};
export const TiffWindowContext = createContext<TiffWindowActions | null>(null);
export const CropErrorsContext = createContext<{
  errors: ReadonlyMap<string, string>;
  retry: () => void;
} | null>(null);
