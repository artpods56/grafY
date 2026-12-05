import { describe, expect, it } from "vitest";

import {
  failureFix,
  failurePhrase,
  isFailureCode,
  withFailureFix,
} from "./failure-reasons";

describe("isFailureCode", () => {
  it("accepts each code the API defines", () => {
    for (const code of [
      "missing_key",
      "key_rejected",
      "missing_engine",
      "missing_input",
      "items_failed",
      "provider_unavailable",
      "invalid_setting",
      "conversion_failed",
      "step_reported",
      "interrupted",
      "internal",
    ]) {
      expect(isFailureCode(code)).toBe(true);
    }
  });

  it("refuses anything else", () => {
    expect(isFailureCode("gone_wrong")).toBe(false);
    expect(isFailureCode(null)).toBe(false);
    expect(isFailureCode(404)).toBe(false);
  });
});

describe("failurePhrase", () => {
  it("names the secret a missing key wants", () => {
    expect(failurePhrase("missing_key", { secret_name: "api_key" })).toBe(
      "A step is missing its api_key key.",
    );
  });

  it("names the provider that refused the key", () => {
    expect(
      failurePhrase("key_rejected", { provider: "Mistral", status: 401 }),
    ).toBe("Mistral did not accept this key.");
  });

  it("falls back to no provider when the detail holds none", () => {
    expect(failurePhrase("key_rejected", null)).toBe(
      "The provider did not accept this key.",
    );
  });

  it("names the input a connection is missing on", () => {
    expect(failurePhrase("missing_input", { port: "image" })).toBe(
      "A step is missing a connection to the image input.",
    );
  });

  it("names the setting a step cannot use", () => {
    expect(failurePhrase("invalid_setting", { field: "window.start" })).toBe(
      "A step has a window.start setting it cannot use.",
    );
  });
});

describe("failureFix", () => {
  it("sends a missing key to Credentials by name", () => {
    expect(failureFix("missing_key", { secret_name: "api_key" })).toBe(
      "Add the api_key key in Workspace Settings, under Credentials, then run again.",
    );
  });

  it("tells the author a retried mapped step keeps its finished items", () => {
    expect(failureFix("items_failed", { count: 3, total: 12 })).toBe(
      "Run it again: the items that already finished are kept, so only the failed ones are retried.",
    );
  });

  it("has no fix when the step's own words already say how", () => {
    expect(failureFix("step_reported", { message: "Each slot needs…" })).toBe(
      null,
    );
    expect(failureFix("internal", null)).toBe(null);
  });
});

describe("withFailureFix", () => {
  it("appends the fix to the step's own words on its own line", () => {
    expect(
      withFailureFix(
        "Node 'ocr-1' could not build the service.",
        "missing_engine",
        { port: "engine" },
      ),
    ).toBe(
      "Node 'ocr-1' could not build the service.\n" +
        "Connect an engine to the engine input, then run again.",
    );
  });

  it("phrases the failure itself when no message was recorded", () => {
    expect(
      withFailureFix(null, "provider_unavailable", { provider: "Mistral" }),
    ).toBe(
      "Mistral could not be reached.\n" +
        "Wait a moment and run it again. If it keeps failing, check the provider's status.",
    );
  });

  it("passes a message without a code through unchanged", () => {
    expect(withFailureFix("It broke.", null, null)).toBe("It broke.");
  });

  it("keeps a code without a fix on the step's own words", () => {
    expect(
      withFailureFix(
        "Each slot needs exactly one connection.",
        "step_reported",
        {
          message: "Each slot needs exactly one connection.",
        },
      ),
    ).toBe("Each slot needs exactly one connection.");
  });
});
