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
      sentence: "Read document couldn’t start: Mistral OCR needs an API key.",
      action: "step.addKey",
      actionLabel: "Add key",
      engineNodeId: "m",
    });
  });

  it("describes a failed lookup and its retry in items", () => {
    const detail = { count: 1, total: 4, first: 2 };

    const failure = failureCopy({
      code: "items_failed",
      step: "Look up places",
      detail,
    });

    expect(failure.sentence).toBe("Look up places failed on item 2 of 4.");
    expect(failure.actionLabel).toBe("Retry failed items");
    expect(failure.note).toBe("3 items are done and won’t be processed again.");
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

  it("numbers failed items from one and offers a retry", () => {
    const detail = { count: 2, total: 200, attempted: 200, first: 56 };

    const failure = copy("items_failed", detail);

    expect(failure).toMatchObject({
      sentence:
        "Read document failed on 2 of 200 items, starting with item 57.",
      action: "run.retryFailed",
      actionLabel: "Retry failed items",
      note: "198 items are done and won’t be processed again.",
    });
  });

  it("counts only attempted items when the step stopped early", () => {
    const detail = { count: 5, total: 200, attempted: 9, first: 0 };

    const aborted = copy("items_failed", detail);

    expect(aborted.sentence).toBe(
      "Read document failed on 5 of 200 items, starting with item 1. Tried 9 of 200 items.",
    );
    expect(aborted.note).toBe("4 items are done and won’t be processed again.");
  });

  it.each([
    [1, 1, undefined],
    [2, 3, "1 item is done and won’t be processed again."],
  ] as const)(
    "describes what a retry keeps when %i of %i items fail",
    (count, total, expected) => {
      const detail = { count, total, attempted: total, first: 0 };

      const failure = copy("items_failed", detail);

      expect(failure.note).toBe(expected);
    },
  );

  it("includes the failed item’s reason only when the server supplies it", () => {
    const summary = { count: 1, total: 10, attempted: 10, first: 3 };
    const items = [{ index: 3, code: "step_reported", message: "Blank page." }];

    const rest = copy("items_failed", { ...summary, items });
    const room = copy("items_failed", summary);

    expect(rest.sentence).toBe(
      "Read document failed on item 4 of 10. Blank page.",
    );
    expect(room.sentence).toBe("Read document failed on item 4 of 10.");
  });

  it("names the engine a missing key belongs to by its title, never its id", () => {
    expect(
      copy("missing_key", { secret_name: "api_key", node_id: "ocr" }),
    ).toMatchObject({
      sentence: "Read document couldn’t start: Mistral OCR needs an API key.",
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
    ).toBe("Mistral OCR didn’t accept its API key.");
    expect(
      copy("provider_unavailable", { provider: "mistral", status: null }),
    ).toMatchObject({
      sentence: "Mistral OCR couldn’t be reached. Try again in a moment.",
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
    ).toBe("Mistral OCR has a setting this version doesn’t use: “dpi”.");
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
