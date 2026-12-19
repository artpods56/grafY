import type { SubmitReviewDecisionsRequest } from "@/lib/api";
import { ApiError } from "@/lib/api/client";

import type { SharedEditEffect } from "../../artifacts/presentation/shared-record-edit-reducer";

/** The server owns the author, timestamp, evidence and all untouched decisions. */
export function reviewSubmission(
  effect: SharedEditEffect,
  dirtyKeys: ReadonlySet<string>,
): SubmitReviewDecisionsRequest {
  const changes: SubmitReviewDecisionsRequest["changes"][number][] = [];
  const reset: string[] = [];
  for (const key of dirtyKeys) {
    const decision = effect.decisions[key];
    if (!Object.hasOwn(effect.decisions, key) || !decision) {
      reset.push(key);
      continue;
    }
    changes.push({
      record_key: key,
      decision_status: decision.status,
      picked_candidate: decision.pickedCandidate,
      decision_lon: decision.lon,
      decision_lat: decision.lat,
      decision_note: decision.note,
      field_overrides: decision.fieldOverrides,
      based_on_hash: decision.basedOnHash,
    });
  }
  return {
    expected_decisions_artifact_id: effect.derivedFromArtifactId,
    changes,
    reset_keys: reset,
  };
}

export function reviewSubmissionError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409)
      return "The data or decisions have changed. Your edits are still here. Check them before saving again.";
    if (error.status === 403)
      return "You no longer have permission to save decisions.";
    if (error.status === 422 || error.status === 400)
      return "Check your edits and the selected candidates before saving again.";
  }
  return "Your edits are still here. Check your connection and try again.";
}
