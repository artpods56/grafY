"use client";

import * as React from "react";

/**
 * What a panel body may ask of the compact sheet it sits in. Off the phone
 * there is no sheet and the calls do nothing.
 */
export interface PanelSheetControls {
  /** Drop the sheet to half, so the canvas above shows what a row revealed. */
  readonly lowerToHalf: () => void;
}

const NO_SHEET: PanelSheetControls = { lowerToHalf: () => undefined };

export const PanelSheetContext =
  React.createContext<PanelSheetControls>(NO_SHEET);

export function usePanelSheet(): PanelSheetControls {
  return React.useContext(PanelSheetContext);
}
