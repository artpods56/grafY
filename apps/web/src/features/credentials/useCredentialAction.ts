"use client";

import { ApiError } from "@/lib/api/client";
import { credentialVerificationFailure } from "@/lib/api/credentials";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import {
  credentialActionReducer,
  type CredentialAction,
  type CredentialActionEffect,
  type CredentialActionOutcome,
  type CredentialActionState,
} from "./credential-action-state";

/** The word a failed request leaves in its row's status slot. */
export function credentialFailureLabel(error: unknown): string {
  if (!(error instanceof ApiError)) return "No connection";
  if (error.status >= 500) return "Server error";
  if (error.status === 401 || error.status === 403) return "Not allowed";
  if (error.status === 409) return "Out of date";
  return "Failed";
}

export function useCredentialAction<Operation>(
  run: (operation: Operation) => Promise<CredentialActionOutcome | void>,
) {
  return useEffectReducer<
    CredentialActionState,
    CredentialAction<Operation>,
    CredentialActionEffect<Operation>
  >(
    credentialActionReducer,
    { kind: "idle" },
    (effect, dispatch) => {
      void run(effect.operation).then(
        (outcome) =>
          dispatch({ kind: "resolve", outcome: outcome ?? undefined }),
        (error: unknown) =>
          dispatch({
            kind: "reject",
            label: credentialFailureLabel(error),
            message: credentialVerificationFailure(error).message,
          }),
      );
    },
    { flush: "sync" },
  );
}
