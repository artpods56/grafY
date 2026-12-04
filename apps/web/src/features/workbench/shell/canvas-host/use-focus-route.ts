"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import {
  createHistoryParamWriter,
  type HistoryParamWriter,
} from "@/lib/url/history-param";

import { FOCUS_PARAM, parseFocusParam } from "../../cell-canvas/card-focus";

export interface FocusRoute {
  /** The card ids `?focus=` names, in pane order (unknown ids included). */
  focusedCardIds: readonly string[];
  /** Opens (push), changes (replace) or, with `[]`, closes (back) focus. */
  setFocusedCardIds: (next: readonly string[]) => void;
  /**
   * Whether the current history entry is the one focus pushed: Review, opened
   * over focus, takes that entry over (and goes back over it on close).
   */
  ownsEntry: () => boolean;
}

/**
 * The shell's owner of `?focus=`, fed to the canvas as `focusedCardIds` and
 * `onFocusChange` (CT2). It keeps the canvas's own algorithm and writes
 * through `lib/url/history-param.ts`: opening pushes one entry, changing the
 * panes replaces it, closing goes back over it (or replaces, on a page loaded
 * with focus already open). Params it does not own, such as `graph` and `at`,
 * pass through.
 *
 * Owning it here lets Review and focus share one URL writer (§2.3 rule 2),
 * and lets a command open focus without faking an F key press.
 */
export function useFocusRoute(): FocusRoute {
  // Null outside the App Router, whatever the type says: no focus to read.
  const searchParams: URLSearchParams | null = useSearchParams();
  const raw = searchParams?.get(FOCUS_PARAM) ?? null;
  const focusedCardIds = React.useMemo(() => parseFocusParam(raw), [raw]);

  const writerRef = React.useRef<HistoryParamWriter | null>(null);
  React.useEffect(
    () => () => {
      writerRef.current?.dispose();
      writerRef.current = null;
    },
    [],
  );

  const setFocusedCardIds = React.useCallback((next: readonly string[]) => {
    writerRef.current ??= createHistoryParamWriter(FOCUS_PARAM);
    writerRef.current.write(next.length > 0 ? next.join(",") : null);
  }, []);

  const ownsEntry = React.useCallback(
    () => writerRef.current?.ownsEntry() ?? false,
    [],
  );

  return { focusedCardIds, setFocusedCardIds, ownsEntry };
}
