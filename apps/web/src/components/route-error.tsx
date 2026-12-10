"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button, ButtonLink } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { t } from "@/lib/i18n";
import { reportClientError } from "@/lib/report-client-error";
import { tokens } from "@/lib/stylex/tokens.stylex";

const s = stylex.create({
  root: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "480px",
    marginInline: "auto",
    paddingBlock: "12vh",
    paddingInline: tokens.space4,
    color: tokens.colorText,
    display: "flex",
    flexDirection: "column",
    gap: tokens.space3,
  },
  title: {
    margin: 0,
    fontSize: tokens.fontSizeLg,
    fontWeight: 600,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    gap: tokens.space2,
  },
});

export interface RouteErrorProps {
  /** The error Next hands an `error.tsx`. */
  readonly error: Error & { digest?: string };
  /** Next's `unstable_retry`: re-fetches and re-renders the segment. */
  readonly onRetry: () => void;
  /** Names the segment in the report: "route /workspaces/[workspaceSlug]". */
  readonly boundary: string;
  /** The way out to a page that probably still works. */
  readonly back?: { readonly href: string; readonly label: string };
  /** Further actions after Try again, e.g. a hard reload. */
  readonly children?: React.ReactNode;
}

/**
 * The page an `error.tsx` draws: what happened, Try again, and the way back
 * to the list. Next shows a server error with a generic message and a digest
 * that matches the server log, so the digest is the one thing worth printing.
 */
export function RouteError({
  error,
  onRetry,
  boundary,
  back,
  children,
}: RouteErrorProps) {
  React.useEffect(() => {
    reportClientError(error, { boundary, digest: error.digest });
  }, [error, boundary]);

  return (
    <section {...stylex.props(s.root)}>
      <h1 {...stylex.props(s.title)}>{t("app.error.page.title")}</h1>
      <Notice tone="danger">
        <div>{t("app.error.page.body")}</div>
        {error.digest ? (
          <div>{t("app.error.page.reference", { digest: error.digest })}</div>
        ) : null}
      </Notice>
      <div {...stylex.props(s.actions)}>
        <Button variant="primary" onClick={onRetry}>
          {t("app.error.tryAgain")}
        </Button>
        {back ? <ButtonLink href={back.href}>{back.label}</ButtonLink> : null}
        {children}
      </div>
    </section>
  );
}
