"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import { FOCUS_PARAM, parseFocusParam } from "./card-focus";

/**
 * The focused card ids, read from and written to the `focus` query parameter
 * through the native History API, which Next keeps in step with
 * `useSearchParams`.
 *
 * Opening focus pushes an entry, so Back (or a phone's back swipe) leaves it.
 * Changing the panes while open replaces that entry. Closing goes back over
 * the entry this hook pushed; a focus the page was opened on (a shared link)
 * has no entry of ours under it, so closing that one replaces instead.
 *
 * Ids that name no card on this canvas (a peer removed it) are dropped.
 */
export function useCardFocus(knownCardIds: ReadonlySet<string>): {
  focusedCardIds: readonly string[];
  setFocusedCardIds: (next: readonly string[]) => void;
} {
  // Null outside the App Router (a canvas mounted on its own in a test),
  // whatever the type says: there is then no focus to read.
  const searchParams: URLSearchParams | null = useSearchParams();
  const raw = searchParams?.get(FOCUS_PARAM) ?? null;
  const focusedCardIds = React.useMemo(
    () => parseFocusParam(raw).filter((id) => knownCardIds.has(id)),
    [raw, knownCardIds],
  );
  const pushedEntryRef = React.useRef(false);

  React.useEffect(() => {
    // Back or Forward moved over our entry: it is no longer ours to pop.
    const onPopState = () => {
      pushedEntryRef.current = false;
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  const setFocusedCardIds = React.useCallback((next: readonly string[]) => {
    const params = new URLSearchParams(window.location.search);
    const wasOpen = parseFocusParam(params.get(FOCUS_PARAM)).length > 0;
    if (next.length > 0) params.set(FOCUS_PARAM, next.join(","));
    else params.delete(FOCUS_PARAM);
    const query = params.toString();
    const url = `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`;
    if (!wasOpen && next.length > 0) {
      window.history.pushState(null, "", url);
      pushedEntryRef.current = true;
      return;
    }
    if (next.length === 0 && pushedEntryRef.current) {
      pushedEntryRef.current = false;
      window.history.back();
      return;
    }
    window.history.replaceState(null, "", url);
  }, []);

  return { focusedCardIds, setFocusedCardIds };
}
