import { describe, expect, it } from "vitest";

import { readFailureCopy } from "./read-failure";

describe("readFailureCopy", () => {
  const context = { step: "Read document", nodeId: "read" };

  it("prefers the code over the message", () => {
    expect(
      readFailureCopy(
        {
          code: "step_reported",
          detail: { message: "The page is empty." },
          message: "Node 'read' operator x failed (ValueError): boom",
        },
        context,
      ).sentence,
    ).toBe("Read document: The page is empty.");
  });

  it("reads a missing code as internal, never the raw message", () => {
    const copy = readFailureCopy(
      {
        code: null,
        message: "Read document needs “Pages” connected before it can run.",
      },
      context,
    );
    expect(copy.code).toBe("internal");
    expect(copy.sentence).not.toContain("Pages");
  });
});
