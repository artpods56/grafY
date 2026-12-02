import { describe, expect, it } from "vitest";

import type { SavedGraphNode } from "@/lib/api";

import {
  copyNodeSettings,
  pasteSettingsReason,
  settingsPastePatch,
  type CopiedNodeSettings,
} from "./node-settings-clipboard";

function node(
  operatorId: string,
  config: Record<string, unknown> | undefined,
  kind: SavedGraphNode["kind"] = "builtin",
): Pick<SavedGraphNode, "kind" | "operator_id" | "config"> {
  return { kind, operator_id: operatorId, config };
}

function spec(fields: readonly string[]) {
  return {
    config_schema: {
      properties: Object.fromEntries(
        fields.map((field) => [field, { type: "string" }]),
      ),
    },
  };
}

describe("copyNodeSettings", () => {
  it("holds the operator and a copy of its configuration", () => {
    const config = { model: "qwen", temperature: 0 };
    const copied = copyNodeSettings(node("llm.ocr.vision", config));

    expect(copied).toEqual({
      operator_id: "llm.ocr.vision",
      config,
    });
    // The clipboard owns its copy: later edits of the node do not reach it.
    config.model = "changed";
    expect(copied?.config.model).toBe("qwen");
  });

  it("copies a node without configuration as an empty one", () => {
    expect(copyNodeSettings(node("split.text", undefined))).toEqual({
      operator_id: "split.text",
      config: {},
    });
  });

  it("refuses a call node, which owns no settings", () => {
    expect(copyNodeSettings(node("callee-graph", {}, "call"))).toBeNull();
  });
});

describe("pasteSettingsReason", () => {
  it("names the missing copy, the other operator, and the call node", () => {
    const clipboard: CopiedNodeSettings = {
      operator_id: "llm.ocr.vision",
      config: {},
    };
    const builtin = node("llm.ocr.vision", {});
    expect(pasteSettingsReason(null, builtin)).toBe(
      "Copy settings from a node first.",
    );
    expect(pasteSettingsReason(clipboard, node("mistral.ocr", {}))).toBe(
      "The copied settings belong to another kind of node.",
    );
    expect(pasteSettingsReason(clipboard, node("callee", {}, "call"))).toBe(
      "A call to a Graph has no settings.",
    );
    expect(pasteSettingsReason(clipboard, builtin)).toBeNull();
  });
});

describe("settingsPastePatch", () => {
  const clipboard: CopiedNodeSettings = {
    operator_id: "llm.ocr.vision",
    config: {
      model: "qwen",
      system_prompt: "Transcribe",
      base_url: "https://legacy.example",
    },
  };

  it("pastes only the fields this operator version still declares", () => {
    const patch = settingsPastePatch(
      clipboard,
      node("llm.ocr.vision", {}),
      spec(["model", "temperature"]),
    );
    expect(patch).toEqual({ model: "qwen" });
  });

  it("pastes every copied field the target schema names", () => {
    const patch = settingsPastePatch(
      clipboard,
      node("llm.ocr.vision", {}),
      spec(["model", "system_prompt", "user_prompt"]),
    );
    expect(patch).toEqual({
      model: "qwen",
      system_prompt: "Transcribe",
    });
  });

  it("refuses a paste onto another kind of node or with nothing to say", () => {
    expect(
      settingsPastePatch(clipboard, node("mistral.ocr", {}), spec(["model"])),
    ).toBeNull();
    expect(
      settingsPastePatch(clipboard, node("llm.ocr.vision", {}), spec([])),
    ).toBeNull();
  });
});
