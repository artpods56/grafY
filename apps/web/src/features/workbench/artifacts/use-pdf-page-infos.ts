"use client";

import * as React from "react";

import { ApiError, notifyUnauthorized } from "@/lib/api/client";
import { getPdfInfo, pdfPath } from "@/lib/api/pdf";

export type PdfPageInfoState =
  | { readonly status: "ready"; readonly pageCount: number }
  | { readonly status: "error"; readonly message: string };

export function pdfFailureMessage(status: number): string {
  if (status === 401 || status === 403 || status === 404) {
    return "This document is no longer available to you.";
  }
  if (status === 413) return "This document is too large to preview.";
  if (status === 415 || status === 422) return "This file cannot be displayed.";
  return "Could not load this document. Try again.";
}

const EMPTY_PDF_PAGE_INFOS: ReadonlyMap<string, PdfPageInfoState> = new Map();

/**
 * Loads page counts for single-artifact PDF cards currently on the canvas.
 * Results stay cached per `(workspaceId, artifactId)` until retried, so
 * re-renders and canvas edits never re-fetch `/pdf/info`.
 */
export function usePdfPageInfos(
  workspaceId: string | null | undefined,
  artifactIds: readonly string[],
): {
  pageInfos: ReadonlyMap<string, PdfPageInfoState>;
  retry: (artifactId: string) => void;
} {
  const [entries, setEntries] = React.useState<
    ReadonlyMap<string, PdfPageInfoState>
  >(() => new Map());
  const inFlightRef = React.useRef<Map<string, AbortController>>(new Map());
  const idsKey = artifactIds.join("\0");

  React.useEffect(() => {
    const activeKeys = new Set<string>();
    if (workspaceId && idsKey) {
      for (const artifactId of idsKey.split("\0")) {
        if (!artifactId) continue;
        activeKeys.add(`${workspaceId}:${artifactId}`);
      }
    }

    for (const [key, controller] of inFlightRef.current) {
      if (!activeKeys.has(key)) {
        controller.abort();
        inFlightRef.current.delete(key);
      }
    }

    if (!workspaceId) return;
    for (const key of activeKeys) {
      if (entries.has(key) || inFlightRef.current.has(key)) continue;
      const artifactId = key.slice(workspaceId.length + 1);
      const controller = new AbortController();
      inFlightRef.current.set(key, controller);
      getPdfInfo(pdfPath(workspaceId, artifactId), controller.signal)
        .then((info) => {
          inFlightRef.current.delete(key);
          if (controller.signal.aborted) return;
          setEntries((current) => {
            const next = new Map(current);
            next.set(key, { status: "ready", pageCount: info.page_count });
            return next;
          });
        })
        .catch((failure: unknown) => {
          inFlightRef.current.delete(key);
          if (controller.signal.aborted) return;
          const status = failure instanceof ApiError ? failure.status : 0;
          if (status === 401) notifyUnauthorized();
          setEntries((current) => {
            const next = new Map(current);
            next.set(key, {
              status: "error",
              message: pdfFailureMessage(status),
            });
            return next;
          });
        });
    }
  }, [entries, idsKey, workspaceId]);

  React.useEffect(
    () => () => {
      for (const controller of inFlightRef.current.values()) {
        controller.abort();
      }
      inFlightRef.current.clear();
    },
    [],
  );

  const retry = React.useCallback(
    (artifactId: string) => {
      if (!workspaceId) return;
      const key = `${workspaceId}:${artifactId}`;
      const existing = inFlightRef.current.get(key);
      if (existing) {
        existing.abort();
        inFlightRef.current.delete(key);
      }
      setEntries((current) => {
        if (!current.has(key)) return current;
        const next = new Map(current);
        next.delete(key);
        return next;
      });
    },
    [workspaceId],
  );

  const pageInfos = React.useMemo(() => {
    if (!workspaceId || !idsKey) return EMPTY_PDF_PAGE_INFOS;
    let map: Map<string, PdfPageInfoState> | null = null;
    for (const artifactId of idsKey.split("\0")) {
      if (!artifactId) continue;
      const entry = entries.get(`${workspaceId}:${artifactId}`);
      if (!entry) continue;
      if (!map) map = new Map();
      map.set(artifactId, entry);
    }
    return map ?? EMPTY_PDF_PAGE_INFOS;
  }, [entries, idsKey, workspaceId]);

  return { pageInfos, retry };
}
