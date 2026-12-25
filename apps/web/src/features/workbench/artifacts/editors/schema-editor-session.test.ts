import { describe, expect, it } from "vitest";

import { runEffectSequence } from "@/lib/state/effect-reducer";

import { schemaEditorValue } from "./schema-editor-reducer";
import {
  initialSchemaEditorSession,
  reduceSchemaEditorSession,
} from "./schema-editor-session";

const baseline = JSON.stringify({
  type: "object",
  properties: { city: { type: "string" } },
  required: ["city"],
});

const cityId = "/properties/city";

function rename(name: string) {
  return {
    type: "edit",
    action: { type: "field-rename", id: cityId, name },
  } as const;
}

describe("schema editor session", () => {
  it("publishes a valid edit with the serialized schema", () => {
    const result = runEffectSequence(
      reduceSchemaEditorSession,
      initialSchemaEditorSession(baseline),
      [rename("town")],
    );

    expect(result.effects).toHaveLength(1);
    const published = result.effects[0]!;
    expect(published.type).toBe("publish");
    if (published.type !== "publish") throw new Error("Expected publish");
    expect(JSON.parse(published.value)).toEqual({
      type: "object",
      properties: { town: { type: "string" } },
      required: ["town"],
    });
  });

  it("publishes nothing for an invalid draft", () => {
    const result = runEffectSequence(
      reduceSchemaEditorSession,
      initialSchemaEditorSession(baseline),
      [rename("")],
    );

    expect(result.effects).toEqual([]);
    expect(result.state.editor.invalidFieldEdits).toBe(true);
  });

  it("reset restores the baseline and publishes it", () => {
    const result = runEffectSequence(
      reduceSchemaEditorSession,
      initialSchemaEditorSession(baseline),
      [rename("town"), { type: "reset" }],
    );

    expect(result.effects.map((effect) => effect.type)).toEqual([
      "publish",
      "publish",
    ]);
    expect(result.effects[1]).toEqual({ type: "publish", value: baseline });
    expect(schemaEditorValue(result.state.editor)).toBe(baseline);
    expect(result.state.baselineText).toBe(baseline);
  });

  it("save emits the serialized schema when the draft is valid", () => {
    const result = runEffectSequence(
      reduceSchemaEditorSession,
      initialSchemaEditorSession(baseline),
      [rename("town"), { type: "save" }],
    );

    expect(result.effects.map((effect) => effect.type)).toEqual([
      "publish",
      "save",
    ]);
    const saved = result.effects[1]!;
    if (saved.type !== "save") throw new Error("Expected save");
    expect(JSON.parse(saved.value).properties).toEqual({
      town: { type: "string" },
    });
  });

  it("save emits save-rejected for an invalid draft and keeps the errors", () => {
    const edited = runEffectSequence(
      reduceSchemaEditorSession,
      initialSchemaEditorSession(baseline),
      [rename("")],
    ).state;

    const result = runEffectSequence(reduceSchemaEditorSession, edited, [
      { type: "save" },
    ]);

    expect(result.effects).toEqual([{ type: "save-rejected" }]);
    expect(result.state).toBe(edited);
    expect(result.state.editor.invalidFieldEdits).toBe(true);
  });

  it("save-rejected leaves an invalid JSON draft unpublished and unsaved", () => {
    const result = runEffectSequence(
      reduceSchemaEditorSession,
      initialSchemaEditorSession(baseline),
      [
        { type: "edit", action: { type: "set-mode", mode: "json" } },
        { type: "edit", action: { type: "json-change", text: "not json" } },
        { type: "save" },
      ],
    );

    expect(result.effects).toEqual([{ type: "save-rejected" }]);
  });
});
