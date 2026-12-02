"use client";

import { useEffect, useMemo, useState } from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronLeft, ChevronRight, RotateCw } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { ApiError, notifyUnauthorized } from "@/lib/api/client";
import { getPdfInfo, pdfPageUrl, pdfPath, type PdfInfo } from "@/lib/api/pdf";
import { tokens } from "@/lib/stylex/tokens.stylex";

const CONTROL_HEIGHT = 20; // IconButton's 2xs size.
const CONTROL_INSET = 4;

function pdfFailure(status: number): string {
  if (status === 401 || status === 403 || status === 404)
    return "This document is no longer available to you.";
  if (status === 413) return "This document is too large to preview.";
  if (status === 415 || status === 422) return "This file cannot be displayed.";
  return "Could not load this document. Try again.";
}

const s = stylex.create({
  root: {
    position: "relative",
    width: "100%",
    height: "100%",
    backgroundColor: tokens.colorSurface,
  },
  // Keep the page clear of the controls strip below it.
  page: {
    position: "absolute",
    inset: 0,
    bottom: CONTROL_HEIGHT + CONTROL_INSET * 2,
    zIndex: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  pageImage: {
    maxWidth: "100%",
    maxHeight: "100%",
  },
  status: {
    position: "absolute",
    inset: 0,
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
  },
  controls: {
    position: "absolute",
    bottom: CONTROL_INSET,
    left: 4,
    right: 4,
    zIndex: 1,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    backgroundColor: tokens.colorSurface,
    borderRadius: tokens.radiusSm,
    fontSize: tokens.fontSizeXs,
  },
});

/**
 * A stored PDF document as a sequence of page rasters: one page at a time,
 * straight from the artifact's preview routes. The stored `file.pdf@1` row is
 * never retyped; this view only reads its rendered pages.
 */
export function PdfArtifactView({
  workspaceId,
  artifactId,
}: {
  workspaceId: string;
  artifactId: string;
}) {
  const path = useMemo(
    () => pdfPath(workspaceId, artifactId),
    [workspaceId, artifactId],
  );
  const [info, setInfo] = useState<PdfInfo | null>(null);
  const [page, setPage] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    getPdfInfo(path, controller.signal)
      .then((next) => {
        setInfo(next);
        setError(null);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        const status = failure instanceof ApiError ? failure.status : 0;
        if (status === 401) notifyUnauthorized();
        setError(pdfFailure(status));
      });
    return () => controller.abort();
  }, [path, attempt]);

  const pageCount = info?.page_count ?? 0;
  const shownPage = Math.min(page, Math.max(0, pageCount - 1));

  return (
    <section
      data-pdf-artifact=""
      onPointerDown={(event) => event.stopPropagation()}
      {...stylex.props(s.root)}
    >
      {error ? (
        <div role="status" {...stylex.props(s.status)}>
          {error}
        </div>
      ) : pageCount === 0 ? (
        <div role="status" {...stylex.props(s.status)}>
          Loading document…
        </div>
      ) : (
        <div {...stylex.props(s.page)}>
          {/* eslint-disable-next-line @next/next/no-img-element -- authenticated artifact bytes have no predictable size for the image optimizer */}
          <img
            src={pdfPageUrl(path, shownPage)}
            alt={`Page ${shownPage + 1} of ${pageCount}`}
            draggable={false}
            data-pdf-page={shownPage}
            {...stylex.props(s.pageImage)}
          />
        </div>
      )}
      {(pageCount > 1 || error) && (
        <div {...stylex.props(s.controls)}>
          {pageCount > 1 && !error && (
            <>
              <IconButton
                size="2xs"
                label="Previous page"
                disabled={shownPage === 0}
                onClick={() => setPage(shownPage - 1)}
              >
                <ChevronLeft size={14} />
              </IconButton>
              <span>
                Page {shownPage + 1} of {pageCount}
              </span>
              <IconButton
                size="2xs"
                label="Next page"
                disabled={shownPage + 1 === pageCount}
                onClick={() => setPage(shownPage + 1)}
              >
                <ChevronRight size={14} />
              </IconButton>
            </>
          )}
          {error && (
            <IconButton
              size="2xs"
              label="Retry document"
              onClick={() => {
                setError(null);
                setAttempt(attempt + 1);
              }}
            >
              <RotateCw size={14} />
            </IconButton>
          )}
        </div>
      )}
    </section>
  );
}
