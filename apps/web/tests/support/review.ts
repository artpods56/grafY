import type { Browser } from "@e2e-dev/web";
import { expect, type PersonApi } from "./stack";

/** Observe the real submission in either mode, leaving the server in charge of the write. */
export async function submitRecord(
  browser: Browser,
  reviewer: PersonApi,
  decisionsPath: string,
  key: string,
  relatedId?: string,
) {
  const row = browser.locator(
    `[data-decision-queue-pane] tr[data-review-key="${key}"]`,
  );
  await row.click();
  const before = await reviewer.get<{
    decisions_artifact_id: string | null;
    evidence_hashes: Record<
      string,
      { item: string; related: Record<string, string> }
    >;
  }>(decisionsPath);
  expect(before.status).toBe(200);
  const evidence = before.body.evidence_hashes[key];
  const hash = relatedId ? evidence?.related[relatedId] : evidence?.item;
  const decision = relatedId
    ? {
        decision_status: "picked",
        picked_candidate: relatedId,
        picked_candidate_source: "related",
      }
    : { decision_status: "approved" };
  expect(hash).toMatch(/^[a-f0-9]{64}$/);

  const submissions: unknown[] = [];
  const endpoint = /\/reviews\/[^/]+\/decisions$/;
  await browser.route(endpoint, async (route) => {
    const { method, url, postData } = route.request;
    if (method === "POST") {
      submissions.push({
        path: new URL(url).pathname,
        body: JSON.parse(postData!),
      });
    }
    await route.continue();
  });
  try {
    const action = relatedId
      ? `[data-related-candidates] [data-candidate-choose="${relatedId}"]`
      : "[data-decision-approve]";
    await browser.locator(action).click();
    const save = browser.locator("[data-decision-save]");
    await save.click();
    await expect(save).toHaveCount(0);
  } finally {
    await browser.unroute(endpoint);
  }
  expect(submissions).toMatchObject([
    {
      path: "/api" + decisionsPath,
      body: {
        expected_decisions_artifact_id: before.body.decisions_artifact_id,
        changes: [{ record_key: key, ...decision, based_on_hash: hash }],
        reset_keys: [],
      },
    },
  ]);
}
