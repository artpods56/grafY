import { describe, expect, it } from "vitest";

import { failureCode, failureCopy } from "./failure-copy";

describe("failureCopy", () => {
  it("words a missing key with Add key", () => {
    expect(
      failureCopy({
        code: "missing_key",
        step: "Read document",
        detail: { engine: "Mistral OCR", engineNodeId: "m" },
      }),
    ).toEqual({
      code: "missing_key",
      sentence: "Read document couldn't start: Mistral OCR needs an API key.",
      action: "step.addKey",
      actionLabel: "Add key",
      engineNodeId: "m",
    });
  });

  it("words failed pages in one and many", () => {
    expect(
      failureCopy({
        code: "items_failed",
        step: "Read document",
        detail: { count: 2, total: 200, first: 14 },
      }).sentence,
    ).toBe(
      "Read document couldn't read 2 of 200 pages, starting with page 14.",
    );
  });

  it("falls back to internal for an unknown code", () => {
    expect(failureCode("something_new")).toBe("internal");
    expect(failureCopy({ code: "internal", step: "Summary" })).toMatchObject({
      sentence: "Summary stopped because of a problem in Grafy.",
      action: "app.feedback",
    });
  });
});
