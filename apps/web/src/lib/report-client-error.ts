import { ApiError } from "@/lib/api/client";

/** What a report says about where the error was caught. */
export interface ClientErrorContext {
  /** The surface that caught it: "artifact pane", "canvas card", "route /workspaces". */
  readonly boundary: string;
  /** React's component stack, when a boundary has one. */
  readonly componentStack?: string;
  /** Overrides the `X-Request-ID` read off an `ApiError`. */
  readonly requestId?: string;
  /** Next's server-side identifier for an error forwarded from a Server Component. */
  readonly digest?: string;
}

/**
 * The one place a client-side failure is reported. Today it logs to the
 * console with the API's `X-Request-ID` when the error carries one, so a person
 * reading a report can find the server log line. A Sentry or GlitchTip
 * integration hooks in here and nowhere else: every boundary and every
 * `error.tsx` calls this function.
 *
 * It never throws: a broken reporter must not take the fallback down with it.
 */
export function reportClientError(
  error: unknown,
  context: ClientErrorContext,
): void {
  try {
    const requestId =
      context.requestId ??
      (error instanceof ApiError ? error.requestId : undefined);
    console.error(`[grafy] client error in ${context.boundary}`, error, {
      ...context,
      requestId,
    });
  } catch {
    // Reporting is best effort.
  }
}
