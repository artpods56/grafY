import { afterEach, expect, it, vi } from "vitest";

import { submitReviewDecisions } from "@/lib/api/reviews";
import { reviewSubmission } from "./review-submission";

afterEach(() => vi.unstubAllGlobals());

it("posts only the fields of changed reviews and sends a reset as a body key", async () => {
  const saved = {
    decisions_artifact_id: "new",
    content_hash: "server",
    decisions: [],
  };
  const fetch = vi
    .fn<typeof globalThis.fetch>()
    .mockResolvedValue(Response.json(saved));
  vi.stubGlobal("fetch", fetch);
  const body = reviewSubmission({
    kind: "submit_decisions",
    baseArtifactId: "previous",
    resetKeys: ["reset/2"],
    changes: [
      {
        dirty: true,
        key: "place/1",
        status: "manual_pin",
        pickedCandidate: null,
        pickedCandidateSource: null,
        lon: 30,
        lat: 54,
        note: "Sheet 9",
        fieldOverrides: { name: "Maslaki" },
        basedOnHash: "source",
        evidence: { summary: "previous proposal" },
      },
    ],
  });
  await expect(
    submitReviewDecisions("a/b", "project", "c/d", "e/f", body),
  ).resolves.toEqual(saved);
  expect(fetch).toHaveBeenCalledTimes(1);
  const call = fetch.mock.calls[0];
  expect(call?.[0]).toBe(
    "/api/v1/workspaces/a%2Fb/projects/project/graphs/c%2Fd/reviews/e%2Ff/decisions",
  );
  expect(call?.[1]?.method).toBe("POST");
  expect(JSON.parse(String(call?.[1]?.body))).toEqual({
    expected_decisions_artifact_id: "previous",
    changes: [
      {
        record_key: "place/1",
        decision_status: "manual_pin",
        picked_candidate: null,
        picked_candidate_source: null,
        decision_lon: 30,
        decision_lat: 54,
        decision_note: "Sheet 9",
        field_overrides: { name: "Maslaki" },
        based_on_hash: "source",
      },
    ],
    reset_keys: ["reset/2"],
  });
});
