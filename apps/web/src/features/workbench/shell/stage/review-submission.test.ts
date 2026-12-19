import { afterEach, expect, it, vi } from "vitest";

import { submitReviewDecisions } from "@/lib/api";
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
  const body = reviewSubmission(
    {
      kind: "persist_decisions_table",
      derivedFromArtifactId: "previous",
      decisions: {
        "place/1": {
          key: "place/1",
          status: "manual_pin",
          pickedCandidate: null,
          lon: 30,
          lat: 54,
          note: "Sheet 9",
          fieldOverrides: { name: "Maslaki" },
          basedOnHash: "source",
          decidedBy: "old author",
          decidedAt: "old timestamp",
          evidence: { summary: "previous proposal" },
        },
      },
    },
    new Set(["place/1", "reset/2"]),
  );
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
