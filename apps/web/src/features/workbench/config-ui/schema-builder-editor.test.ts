import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { planSchemaBuilderConversion } from "../authoring/schema-builder-conversion";
import {
  editSchemaBuilderFields,
  fieldAllowsNull,
} from "../authoring/schema-builder";
import {
  startEditor,
  reduceEditor,
  readBuilderConfig,
  prepareBuilderSave,
  removedInputs,
} from "./schema-builder-editor";

describe("schema editor", () => {
  it("preserves every Chwalewik constraint and reference when reopened and applied", () => {
    const stored = JSON.parse(
      readFileSync("../../tests/e2e/fixtures/chwalewik/builder.json", "utf8"),
    );
    const editor = startEditor(readBuilderConfig(stored));

    const saved = prepareBuilderSave(editor.draft);

    expect(saved.issue).toBeUndefined();
    expect(saved.config).toEqual(stored);
  });

  it("reads an unset nullable as false and keeps nullability when Required changes", () => {
    const { fields } = readBuilderConfig({
      fields: [
        { id: "a", name: "a", kind: "string", nullable: true },
        { id: "b", name: "b", kind: "sequence", item_kind: "string" },
        { id: "c", name: "c", kind: "schema" },
      ],
    });
    const changed = editSchemaBuilderFields(fields, {
      type: "required",
      id: "a",
      required: true,
    });
    expect(fields.map(fieldAllowsNull)).toEqual([true, false, false]);
    expect(changed[0]).toMatchObject({ required: true, nullable: true });
    expect(
      removedInputs(
        { ...readBuilderConfig({}), fields },
        readBuilderConfig({}),
      ),
    ).toEqual(["c"]);
  });

  it("renames a definition and all its references atomically, even across a temporary duplicate", () => {
    const plan = planSchemaBuilderConversion(
      JSON.stringify({
        type: "object",
        $defs: {
          Item: {
            type: "object",
            properties: { color: { $ref: "#/$defs/Color" } },
          },
          Color: { type: "string", enum: ["red"] },
        },
        properties: {
          items: { type: "array", items: { $ref: "#/$defs/Item" } },
          favorite: { $ref: "#/$defs/Color" },
        },
      }),
      (path) => path,
    );
    const state = startEditor(plan.config);
    const duplicate = reduceEditor(state, {
      type: "edit",
      patch: {
        definitions: state.draft.definitions.map((d) => ({
          ...d,
          name: "Item",
        })),
      },
    });
    expect(prepareBuilderSave(duplicate.draft).issue).toContain("duplicate");
    const renamed = reduceEditor(duplicate, {
      type: "edit",
      patch: {
        definitions: duplicate.draft.definitions.map((d, i) =>
          i === 1 ? { ...d, name: "Shade" } : d,
        ),
      },
    });
    const saved = prepareBuilderSave(renamed.draft);
    expect(saved.issue).toBeUndefined();
    expect(saved.config.fields.map((f) => f.ref)).toEqual(["Item", "Shade"]);
    expect(saved.config.definitions[0]?.fields?.[0]?.ref).toBe("Shade");

    const removed = reduceEditor(renamed, {
      type: "edit",
      patch: { definitions: renamed.draft.definitions.slice(0, 1) },
    });
    expect(prepareBuilderSave(removed.draft).issue).toContain(
      "needs a definition",
    );
  });

  it("keeps the draft on a failed import and reviews a valid replacement before saving", () => {
    const initial = startEditor(readBuilderConfig({ title: "Original" }));
    const input = reduceEditor(initial, { type: "section", section: "import" });
    const invalid = reduceEditor(input, {
      type: "review",
      plan: planSchemaBuilderConversion("{}", String),
    });
    expect(invalid).toMatchObject({
      section: "import",
      error: expect.any(String),
      draft: { title: "Original" },
    });

    const reading = reduceEditor(invalid, { type: "read" });
    const text = '{"type":"object","title":"New"}';
    const ready = reduceEditor(reading, { type: "text", text });
    const review = reduceEditor(ready, {
      type: "review",
      plan: planSchemaBuilderConversion(text, String),
    });
    expect(review).toMatchObject({
      section: "fields",
      draft: { title: "New" },
    });
    expect(initial.draft.title).toBe("Original");
  });
});
