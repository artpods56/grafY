"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import { SWRConfig, type Cache, type State } from "swr";

import { Button } from "@/components/ui/button";
import { ThresholdStatus } from "@/components/threshold-status";
import {
  deleteSession,
  getSession,
  oidcLoginUrl,
  safeReturnPath,
} from "@/lib/api/auth";
import { ApiError, onUnauthorized } from "@/lib/api/client";
import type { Session } from "@/lib/api/contract";
import { sandboxSession } from "./dev-session";

/** Skip another focus/visibility probe when the last one succeeded this recently. */
const SESSION_REVALIDATE_INTERVAL_MS = 30_000;

type AuthState =
  | { kind: "loading" }
  | { kind: "signed-out" }
  | { kind: "authenticated"; session: Session }
  | { kind: "expired" }
  | { kind: "unavailable" }
  | { kind: "signing-out" }
  | { kind: "logout-failed" };

interface AuthSessionContextValue {
  session: Session;
  logout: () => Promise<void>;
}

const AuthSessionContext = React.createContext<AuthSessionContextValue | null>(
  null,
);

export function sessionFailureKind(
  error: unknown,
): "signed-out" | "unavailable" {
  return error instanceof ApiError && error.status === 401
    ? "signed-out"
    : "unavailable";
}

function createProtectedSWRCache(): Cache<unknown> {
  return new Map<string, State<unknown>>();
}

function readReturnPath(): string {
  if (typeof window === "undefined") return "/graphs";
  return safeReturnPath(`${window.location.pathname}${window.location.search}`);
}

function openLogin(): void {
  if (typeof window === "undefined") return;
  window.location.assign(oidcLoginUrl(readReturnPath()));
}

function AuthFrame({
  state,
  onLogout,
  onRetry,
  cacheGeneration,
  children,
}: {
  state: AuthState;
  onLogout: () => Promise<void>;
  onRetry: () => void;
  cacheGeneration: number;
  children: React.ReactNode;
}) {
  if (state.kind === "loading") {
    return (
      <ThresholdStatus
        title={t("account.session.checking")}
        detail={t("app.splash.opening")}
        loading
      />
    );
  }
  if (state.kind === "signed-out") {
    return (
      <ThresholdStatus
        title={t("account.session.signIn")}
        detail={t("account.session.signInDetail")}
        action={
          <Button variant="primary" size="lg" onClick={openLogin}>
            {t("account.session.continue")}
          </Button>
        }
      />
    );
  }
  if (state.kind === "expired") {
    return (
      <ThresholdStatus
        title={t("account.session.expired")}
        detail={t("account.session.expiredDetail")}
        action={
          <Button variant="primary" size="lg" onClick={openLogin}>
            {t("account.session.again")}
          </Button>
        }
      />
    );
  }
  if (state.kind === "unavailable") {
    return (
      <ThresholdStatus
        title={t("account.session.unavailable")}
        detail={t("account.session.unavailableDetail")}
        action={
          <Button variant="primary" size="lg" onClick={onRetry}>
            {t("app.error.tryAgain")}
          </Button>
        }
      />
    );
  }
  if (state.kind === "signing-out") {
    return (
      <ThresholdStatus
        title={t("account.session.signingOut")}
        detail={t("account.session.revoking")}
        loading
      />
    );
  }
  if (state.kind === "logout-failed") {
    return (
      <ThresholdStatus
        title={t("account.session.logoutFailed")}
        detail={t("account.session.logoutDetail")}
        action={
          <Button variant="primary" size="lg" onClick={onLogout}>
            {t("app.error.tryAgain")}
          </Button>
        }
      />
    );
  }

  return (
    <SWRConfig
      key={`protected-cache-${cacheGeneration}-${state.session.id}-${state.session.user_id}`}
      value={{ provider: createProtectedSWRCache }}
    >
      <AuthSessionContext.Provider
        value={{ session: state.session, logout: onLogout }}
      >
        {children}
      </AuthSessionContext.Provider>
    </SWRConfig>
  );
}

export function useAuthSession(): AuthSessionContextValue {
  const context = React.useContext(AuthSessionContext);
  if (!context)
    throw new Error("useAuthSession must be used inside AuthSessionBoundary");
  return context;
}

export function useOptionalAuthSession(): AuthSessionContextValue | null {
  return React.useContext(AuthSessionContext);
}

export function AuthSessionBoundary({
  children,
}: {
  children: React.ReactNode;
}) {
  const [state, setState] = React.useState<AuthState>(() => {
    const devSession = sandboxSession();
    return devSession
      ? { kind: "authenticated", session: devSession }
      : { kind: "loading" };
  });
  const [cacheGeneration, setCacheGeneration] = React.useState(0);
  const logoutAttemptRef = React.useRef(0);
  const logoutInFlightRef = React.useRef(false);

  const expireSession = React.useCallback(() => {
    setState((current) =>
      current.kind === "authenticated" ? { kind: "expired" } : current,
    );
  }, []);

  React.useEffect(() => onUnauthorized(expireSession), [expireSession]);

  const loadSession = React.useCallback((signal: AbortSignal) => {
    void getSession(signal)
      .then((session) => {
        setCacheGeneration((current) => current + 1);
        setState({ kind: "authenticated", session });
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        setState({ kind: sessionFailureKind(error) });
      });
  }, []);

  React.useEffect(() => {
    const controller = new AbortController();
    if (sandboxSession()) return () => controller.abort();
    loadSession(controller.signal);
    return () => controller.abort();
  }, [loadSession]);

  React.useEffect(() => {
    if (state.kind !== "authenticated" || sandboxSession()) return;
    if (typeof document === "undefined" || typeof window === "undefined") {
      return;
    }

    const controller = new AbortController();
    let inFlight = false;
    let lastSuccessAt: number | null = null;

    // A session can expire while the tab is hidden, and the canvas may not
    // make another HTTP call. Recheck when the person comes back. A probe
    // already running, or one that succeeded in the last 30s, is skipped.
    // Only HTTP 401 ends the session; a blip leaves it authenticated.
    const probe = () => {
      if (inFlight) return;
      if (
        lastSuccessAt !== null &&
        Date.now() - lastSuccessAt < SESSION_REVALIDATE_INTERVAL_MS
      ) {
        return;
      }
      inFlight = true;
      void getSession(controller.signal)
        .then(() => {
          if (controller.signal.aborted) return;
          lastSuccessAt = Date.now();
        })
        .catch((error: unknown) => {
          if (controller.signal.aborted) return;
          if (error instanceof ApiError && error.status === 401) {
            expireSession();
          }
        })
        .finally(() => {
          inFlight = false;
        });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") probe();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("focus", probe);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("focus", probe);
      controller.abort();
    };
  }, [expireSession, state.kind]);

  const logout = React.useCallback(async () => {
    if (logoutInFlightRef.current) return;
    logoutInFlightRef.current = true;
    const attempt = logoutAttemptRef.current + 1;
    logoutAttemptRef.current = attempt;
    setState({ kind: "signing-out" });
    try {
      await deleteSession();
      if (attempt !== logoutAttemptRef.current) return;
      setState({ kind: "signed-out" });
    } catch (error) {
      if (attempt !== logoutAttemptRef.current) return;
      if (error instanceof ApiError && error.status === 401) {
        setState({ kind: "signed-out" });
        return;
      }
      setState({ kind: "logout-failed" });
    } finally {
      if (attempt === logoutAttemptRef.current)
        logoutInFlightRef.current = false;
    }
  }, []);

  return (
    <AuthFrame
      state={state}
      onLogout={logout}
      cacheGeneration={cacheGeneration}
      onRetry={() => {
        setState({ kind: "loading" });
        loadSession(new AbortController().signal);
      }}
    >
      {state.kind === "authenticated" ? children : null}
    </AuthFrame>
  );
}
