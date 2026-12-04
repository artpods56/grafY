"use client";

import * as React from "react";
import { useSearchParams } from "next/navigation";

import {
  createHistoryParamWriter,
  hrefWithParams,
  type HistoryParamWriter,
} from "@/lib/url/history-param";

import { FOCUS_PARAM } from "../../cell-canvas/card-focus";
import {
  REVIEW_ITEM_PARAM,
  REVIEW_OUTPUT_PARAM,
  REVIEW_PARAM,
} from "../../routes";

/** The output Review shows, read from the URL. */
export interface ReviewTarget {
  readonly nodeId: string;
  readonly port: string;
  /** 0-based; the URL's `item` is 1-based. */
  readonly index: number;
}

export interface ReviewOpenOptions {
  /**
   * Whether focus pushed the entry it is open on (`FocusRoute.ownsEntry`).
   * With focus open, Review replaces its entry (§2.3 rule 2) and takes it over
   * only when focus pushed it.
   */
  readonly focusOwnsEntry?: boolean;
}

export interface ReviewRoute {
  readonly target: ReviewTarget | null;
  /** Opens Review (push, or replace over focus); another output replaces. */
  readonly open: (
    target: { nodeId: string; port: string; index?: number },
    options?: ReviewOpenOptions,
  ) => void;
  /** Changes the page (replace). */
  readonly setIndex: (index: number) => void;
  /** Closes Review: back over its entry, or replace on a loaded link. */
  readonly close: () => void;
  /** Closes Review by replace, whatever entry it is on (switching Graph). */
  readonly dismiss: () => void;
}

/** Parses the URL's review params; null when Review is closed. */
export function parseReviewParams(
  params: Pick<URLSearchParams, "get"> | null,
): ReviewTarget | null {
  const nodeId = params?.get(REVIEW_PARAM) ?? "";
  const port = params?.get(REVIEW_OUTPUT_PARAM) ?? "";
  if (!nodeId || !port) return null;
  const item = Number.parseInt(params?.get(REVIEW_ITEM_PARAM) ?? "1", 10);
  return {
    nodeId,
    port,
    index: Number.isFinite(item) && item > 0 ? item - 1 : 0,
  };
}

/**
 * The owner of `?review=…&output=…&item=…` (§2.3), through
 * `lib/url/history-param.ts`: opening pushes one entry (or replaces focus's),
 * another output or page replaces it, closing goes back over it, so Back
 * closes Review and lands on the same canvas.
 *
 * `isKnown` says whether a step id is in the open Graph (null while the
 * document loads); an unknown one closes Review and calls `onMissing`, which
 * shows "That output is no longer in this graph." (§2.3 rule 4).
 */
export function useReviewRoute({
  isKnown,
  onMissing,
}: {
  readonly isKnown?: (nodeId: string) => boolean | null;
  readonly onMissing?: () => void;
} = {}): ReviewRoute {
  // Null outside the App Router, whatever the type says.
  const searchParams: URLSearchParams | null = useSearchParams();
  const nodeId = searchParams?.get(REVIEW_PARAM) ?? null;
  const port = searchParams?.get(REVIEW_OUTPUT_PARAM) ?? null;
  const item = searchParams?.get(REVIEW_ITEM_PARAM) ?? null;
  const target = React.useMemo(() => {
    const values: Record<string, string | null> = {
      [REVIEW_PARAM]: nodeId,
      [REVIEW_OUTPUT_PARAM]: port,
      [REVIEW_ITEM_PARAM]: item,
    };
    return parseReviewParams({ get: (name) => values[name] ?? null });
  }, [item, nodeId, port]);

  const writerRef = React.useRef<HistoryParamWriter | null>(null);
  const writer = React.useCallback(() => {
    writerRef.current ??= createHistoryParamWriter(REVIEW_PARAM);
    return writerRef.current;
  }, []);
  React.useEffect(
    () => () => {
      writerRef.current?.dispose();
      writerRef.current = null;
    },
    [],
  );

  const open = React.useCallback<ReviewRoute["open"]>(
    ({ nodeId: node, port: output, index = 0 }, options = {}) => {
      const also = {
        [REVIEW_OUTPUT_PARAM]: output,
        [REVIEW_ITEM_PARAM]: String(Math.max(0, index) + 1),
      };
      const focusOpen = Boolean(
        new URL(window.location.href).searchParams.get(FOCUS_PARAM),
      );
      if (focusOpen) {
        writer().write(
          node,
          { ...also, [FOCUS_PARAM]: null },
          { replace: { adopt: options.focusOwnsEntry ?? false } },
        );
        return;
      }
      writer().write(node, also);
    },
    [writer],
  );

  const setIndex = React.useCallback(
    (index: number) => {
      const current = parseReviewParams(
        new URL(window.location.href).searchParams,
      );
      if (!current) return;
      writer().write(current.nodeId, {
        [REVIEW_ITEM_PARAM]: String(Math.max(0, index) + 1),
      });
    },
    [writer],
  );

  const close = React.useCallback(() => {
    writer().write(null, {
      [REVIEW_OUTPUT_PARAM]: null,
      [REVIEW_ITEM_PARAM]: null,
    });
  }, [writer]);

  const dismiss = React.useCallback(() => {
    const href = window.location.href;
    if (!new URL(href).searchParams.get(REVIEW_PARAM)) return;
    window.history.replaceState(
      null,
      "",
      hrefWithParams(href, {
        [REVIEW_PARAM]: null,
        [REVIEW_OUTPUT_PARAM]: null,
        [REVIEW_ITEM_PARAM]: null,
      }),
    );
    // The entry is no longer one Review can go back over.
    writerRef.current?.dispose();
    writerRef.current = null;
  }, []);

  const known = target && isKnown ? isKnown(target.nodeId) : null;
  const missingRef = React.useRef(onMissing);
  React.useLayoutEffect(() => {
    missingRef.current = onMissing;
  });
  React.useEffect(() => {
    if (known !== false) return;
    dismiss();
    missingRef.current?.();
  }, [dismiss, known]);

  return { target, open, setIndex, close, dismiss };
}
