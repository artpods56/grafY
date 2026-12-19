import { t } from "@/lib/i18n";
import type { SubmitReviewDecisionsRequest } from "@/lib/api";
import { ApiError } from "@/lib/api/client";

import type { SharedEditEffect } from "../../artifacts/presentation/shared-record-edit-reducer";

/** The server owns the author, timestamp, evidence and all untouched decisions. */
export function reviewSubmission(
  effect: SharedEditEffect,
): SubmitReviewDecisionsRequest {
  return {
    expected_decisions_artifact_id: effect.baseArtifactId,
    reset_keys: effect.resetKeys,
    changes: effect.changes.map((decision) => ({
      record_key: decision.key,
      decision_status: decision.status,
      picked_candidate: decision.pickedCandidate,
      picked_candidate_source: decision.pickedCandidateSource,
      decision_lon: decision.lon,
      decision_lat: decision.lat,
      decision_note: decision.note,
      field_overrides: decision.fieldOverrides,
      based_on_hash: decision.basedOnHash,
    })),
  };
}

export function reviewSubmissionError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 409) return t("review.queue.stale");
    if (error.status === 403) return t("review.queue.permission");
    if (error.status === 422 || error.status === 400)
      return t("review.queue.invalid");
  }
  return t("review.queue.connection");
}
