"use client";

import * as React from "react";

import type { PaneChromeSlots } from "../../artifacts/presentation/chrome-types";
import {
  PaneChromeProvider,
  samePaneChromeSlots,
  usePaneChrome,
} from "../../artifacts/presentation/pane-chrome-context";
import { useStageMode } from "./stage-mode";

/** A reader keeps the review bar, inspector and page controls. The table's
 * header tools change the saved column layout or export the whole table. */
export function UseTableChrome({
  children,
}: {
  readonly children: React.ReactNode;
}) {
  const mode = useStageMode();
  if (mode === "edit") return <>{children}</>;
  return <ReaderTableChrome>{children}</ReaderTableChrome>;
}

function ReaderTableChrome({
  children,
}: {
  readonly children: React.ReactNode;
}) {
  const [slots, setSlots] = React.useState<PaneChromeSlots>({});
  const publish = React.useCallback((next: PaneChromeSlots) => {
    const visible = { ...next, headerTools: undefined };
    setSlots((current) =>
      samePaneChromeSlots(current, visible) ? current : visible,
    );
  }, []);
  usePaneChrome(slots);
  return <PaneChromeProvider setSlots={publish}>{children}</PaneChromeProvider>;
}
