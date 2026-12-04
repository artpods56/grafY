import { describe, expect, it } from "vitest";

import {
  failureCode,
  failureCopy,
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
