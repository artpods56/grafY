"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { t } from "@/lib/i18n";
import { reportClientError } from "@/lib/report-client-error";
import { tokens } from "@/lib/stylex/tokens.stylex";

const MAX_MESSAGE_CHARACTERS = 200;

const s = stylex.create({
  notice: { padding: tokens.space2 },
});

export interface ErrorBoundaryFallbackProps {
  readonly error: unknown;
  /** Clears the error and renders the children again. */
  readonly reset: () => void;
}

export interface ErrorBoundaryProps {
  /**
   * Names the surface in the report and in the default fallback: "artifact
   * pane", "canvas card". Lower case, no article.
   */
  readonly boundary: string;
  /**
   * The boundary clears its error when any of these changes (compared with
   * `Object.is`), so a pane that moves to another artifact recovers on its own.
   * Pass identities, never an object rebuilt on every render: a changing key
   * retries the children, and a child that keeps failing then reports again.
   */
  readonly resetKeys?: readonly unknown[];
  /** Replaces the default notice, e.g. with a card that keeps its geometry. */
  readonly fallback?: (props: ErrorBoundaryFallbackProps) => React.ReactNode;
  readonly children?: React.ReactNode;
}

type ErrorBoundaryState =
  | { readonly caught: false }
  | { readonly caught: true; readonly error: unknown };

const NOT_CAUGHT: ErrorBoundaryState = { caught: false };

function keysChanged(
  previous: readonly unknown[] = [],
  next: readonly unknown[] = [],
): boolean {
  return (
    previous.length !== next.length ||
    previous.some((key, index) => !Object.is(key, next[index]))
  );
}

function errorMessage(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  return message.slice(0, MAX_MESSAGE_CHARACTERS);
}

/** The notice a boundary draws when its caller supplies no `fallback`. */
export function ErrorBoundaryNotice({
  boundary,
  error,
  reset,
}: ErrorBoundaryFallbackProps & { readonly boundary: string }) {
  return (
    <div {...stylex.props(s.notice)}>
      <Notice
        tone="danger"
        action={
          <Button variant="soft" size="xs" onClick={reset}>
            {t("app.error.tryAgain")}
          </Button>
        }
      >
        <div>{t("app.error.surface", { surface: boundary })}</div>
        <div>{errorMessage(error)}</div>
      </Notice>
    </div>
  );
}

/**
 * Keeps a render error inside the surface that threw it: the rest of the page
 * keeps working and this part shows a fallback with "Try again". Event handlers
 * and async work throw outside React's render and are not caught here.
 */
export class ErrorBoundary extends React.Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  override state: ErrorBoundaryState = NOT_CAUGHT;

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    return { caught: true, error };
  }

  override componentDidCatch(error: unknown, info: React.ErrorInfo) {
    reportClientError(error, {
      boundary: this.props.boundary,
      componentStack: info.componentStack ?? undefined,
    });
  }

  override componentDidUpdate(
    previousProps: ErrorBoundaryProps,
    previousState: ErrorBoundaryState,
  ) {
    // An error caught during this very update must not be cleared by the same
    // update's key change, or a failing child would render twice for one cause.
    if (
      previousState.caught &&
      this.state.caught &&
      keysChanged(previousProps.resetKeys, this.props.resetKeys)
    ) {
      this.reset();
    }
  }

  reset = () => {
    this.setState(NOT_CAUGHT);
  };

  override render() {
    if (!this.state.caught) return this.props.children;
    const { boundary, fallback } = this.props;
    const { error } = this.state;
    return fallback ? (
      fallback({ error, reset: this.reset })
    ) : (
      <ErrorBoundaryNotice
        boundary={boundary}
        error={error}
        reset={this.reset}
      />
    );
  }
}
