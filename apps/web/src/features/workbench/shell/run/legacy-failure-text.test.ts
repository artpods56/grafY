import { describe, expect, it } from "vitest";

import { legacyFailureCopy, legacyFailureFacts } from "./legacy-failure-text";

describe("legacyFailureText", () => {
  it("reads the live-28 service build error as a missing key", () => {
    const copy = legacyFailureCopy(
      "Node 'read-1' could not build the service from node 'mistral-1' (NodeSecretUnavailableError)",
      {
        step: "Read document",
        titleOf: (id) => (id === "mistral-1" ? "Mistral OCR" : undefined),
      },
    );
    expect(copy).toMatchObject({
      code: "missing_key",
      sentence: "Read document couldn't start: Mistral OCR needs an API key.",
      actionLabel: "Add key",
      engineNodeId: "mistral-1",
    });
  });

  it("reads a missing input sentence", () => {
    expect(
      legacyFailureFacts("Summary needs “Text” connected before it can run.", {
        step: "Summary",
      }),
    ).toEqual({
      code: "missing_input",
      step: "Summary",
      detail: { input: "Text" },
    });
  });

  it("keeps a step's own sentence and hides technical text", () => {
    expect(
      legacyFailureCopy("The page is empty.", { step: "Read document" })
        .sentence,
    ).toBe("Read document: The page is empty.");
    const hidden = legacyFailureCopy("the operator raised ZeroDivisionError", {
      step: "Summary",
    });
    expect(hidden.code).toBe("internal");
    expect(hidden.sentence).not.toContain("ZeroDivision");
  });
});
