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

  it("reads the message only when no code was recorded (before 0007)", () => {
    expect(
      readFailureCopy(
        {
          code: null,
          message: "Read document needs “Pages” connected before it can run.",
        },
        context,
      ).code,
    ).toBe("missing_input");
  });
});
