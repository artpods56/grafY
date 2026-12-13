"use client";

import * as React from "react";

import type { ParsedPlaceCandidates } from "./place-candidates-model";
import { readPlaceCandidatesArtifact } from "./read-place-candidates";
import type { LiveToolResult } from "./selection-tools";

/**
 * The places a one-off lookup answered with, kept only while that call is the
 * current one: the read is aborted when it is superseded, and an answer for
 * another fingerprint is never handed out. Null until it arrives, and when it
 * could not be read.
 */
export function usePlaceLookupAnswer(
  workspaceId: string,
  result: LiveToolResult | null,
): ParsedPlaceCandidates | null {
  const ref = result?.primaryRef ?? null;
  const fingerprint = result?.fingerprint ?? null;
  const sourceFallback = result?.tool.title;
  const [read, setRead] = React.useState<{
    readonly fingerprint: string;
    readonly candidates: ParsedPlaceCandidates;
  } | null>(null);

  React.useEffect(() => {
    if (ref === null || fingerprint === null) return;
    const controller = new AbortController();
    readPlaceCandidatesArtifact(
      workspaceId,
      ref,
      { sourceFallback },
      controller.signal,
    ).then(
      (candidates) => {
        if (!controller.signal.aborted) setRead({ fingerprint, candidates });
      },
      () => {
        // Unreadable: the result bar still offers to open it beside.
      },
    );
    return () => controller.abort();
  }, [ref, fingerprint, sourceFallback, workspaceId]);

  if (fingerprint === null || read?.fingerprint !== fingerprint) return null;
  return read.candidates;
}
