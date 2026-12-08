import { describe, expect, it } from "vitest";

import {
  failureCode,
  failureCopy,
  failureSettingsSection,
  structuredFailureFacts,
  type FailureContext,
} from "./failure-copy";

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

describe("structuredFailureFacts", () => {
  const titles: Record<string, string> = {
    read: "Read document",
    ocr: "Mistral OCR",
  };
  const context: FailureContext = {
    step: "Read document",
    nodeId: "read",
    titleOf: (id) => titles[id],
    inputTitleOf: (id, port) =>
      id === "read" && port === "pages" ? "Pages" : undefined,
    engines: [{ id: "ocr", title: "Mistral OCR" }],
  };
  const copy = (
    code: string,
    detail: Record<string, unknown> | null,
    ctx: FailureContext = context,
  ) => failureCopy(structuredFailureFacts(code, detail, ctx));

  it("words failed pages from the server's 0-based indexes, with the abort and Retry", () => {
    expect(
      copy("items_failed", {
        count: 2,
        total: 200,
        attempted: 200,
        first: 56,
      }),
    ).toMatchObject({
      sentence:
        "Read document couldn't read 2 of 200 pages, starting with page 57.",
      action: "run.retryFailed",
      actionLabel: "Retry failed pages",
      note: "198 pages are done and won't be read again.",
    });
    const aborted = copy("items_failed", {
      count: 5,
      total: 200,
      attempted: 9,
      first: 0,
    });
    expect(aborted.sentence).toBe(
      "Read document couldn't read 5 of 200 pages, starting with page 1. 9 of 200 pages were tried.",
    );
    expect(aborted.note).toBe("4 pages are done and won't be read again.");
  });

  it("promises nothing kept when no page finished", () => {
    expect(
      copy("items_failed", { count: 1, total: 1, attempted: 1, first: 0 }).note,
    ).toBeUndefined();
    expect(
      copy("items_failed", { count: 2, total: 3, attempted: 3, first: 0 }).note,
    ).toBe("1 page is done and won't be read again.");
  });

  it("gives one failed page its reason from the REST item list, or none from a room summary", () => {
    expect(
      copy("items_failed", {
        items: [{ index: 3, code: "step_reported", message: "Blank page." }],
        count: 1,
        total: 10,
        attempted: 10,
        first: 3,
      }).sentence,
    ).toBe("Read document couldn't read page 4 of 10: Blank page.");
    expect(
      copy("items_failed", { count: 1, total: 10, attempted: 10, first: 3 })
        .sentence,
    ).toBe("Read document couldn't read page 4 of 10.");
  });

  it("names the engine a missing key belongs to by its title, never its id", () => {
    expect(
      copy("missing_key", { secret_name: "api_key", node_id: "ocr" }),
    ).toMatchObject({
      sentence: "Read document couldn't start: Mistral OCR needs an API key.",
      action: "step.addKey",
      engineNodeId: "ocr",
    });
  });

  it("says a refused key and an unreachable provider", () => {
    expect(
      copy("key_rejected", {
        provider: "mistral",
        status: 401,
        secret_name: "api_key",
        provider_node_id: "ocr",
      }).sentence,
    ).toBe("Mistral OCR didn't accept its API key.");
    expect(
      copy("provider_unavailable", { provider: "mistral", status: null }),
    ).toMatchObject({
      sentence: "Mistral OCR couldn't be reached. Try again in a moment.",
      action: "run.tryAgain",
    });
  });

  it("names an input by its title and an engine's setting against the engine", () => {
    expect(copy("missing_input", { port: "pages" }).sentence).toBe(
      "Read document needs “Pages” before it can run.",
    );
    expect(
      copy("invalid_setting", { field: "dpi", provider_node_id: "ocr" })
        .sentence,
    ).toBe("Mistral OCR has a setting this version doesn't use: “dpi”.");
  });

  it("reads a Run-level detail's step, and the step's own sentence", () => {
    expect(
      copy(
        "step_reported",
        {
          message: "The page is empty.",
          failed_steps: 2,
          step: { graph_id: "g", node_id: "read", call_path: [] },
        },
        { step: "A step", titleOf: (id) => titles[id] },
      ).sentence,
    ).toBe("Read document: The page is empty.");
  });

  it("reads an unknown code as internal", () => {
    expect(copy("brand_new", null).code).toBe("internal");
  });
});

describe("failureSettingsSection", () => {
  it("sends Check key to Settings › API keys and nothing else", () => {
    expect(failureSettingsSection("step.checkKey")).toBe("keys");
    expect(failureSettingsSection("step.addKey")).toBeNull();
    expect(failureSettingsSection(null)).toBeNull();
  });
});
