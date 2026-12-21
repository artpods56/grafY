import { describe, expect, it } from "vitest";

import { parseAnswerFormatPayload } from "./schema-fields";

/** Wrap a JSON Schema the way an answer-format artifact's payload does. */
function payloadOf(schema: unknown): { value: string } {
  return { value: JSON.stringify(schema) };
}

describe("parseAnswerFormatPayload", () => {
  it("splits the top level into arrays and everything else, in order", () => {
    const parsed = parseAnswerFormatPayload(
      payloadOf({
        type: "object",
        properties: {
          title: { type: "string" },
          entities: { type: "array", items: { type: "object" } },
          place: {
            type: "object",
            properties: { city: { type: "string" } },
          },
          events: { type: "array", items: { type: "string" } },
        },
      }),
    );
    expect(parsed).not.toBeNull();
    expect(parsed!.arrays).toEqual(["entities", "events"]);
    expect(parsed!.repeatables).toEqual(["title", "place"]);
  });

  it("reads a nullable array as a list", () => {
    const parsed = parseAnswerFormatPayload(
      payloadOf({
        type: "object",
        properties: {
          tags: { type: ["array", "null"], items: { type: "string" } },
          name: { type: ["string", "null"] },
        },
      }),
    );
    expect(parsed!.arrays).toEqual(["tags"]);
    expect(parsed!.repeatables).toEqual(["name"]);
  });

  it.each(["anyOf", "oneOf"])(
    "lists the Chwalewik records array and page metadata through nullable %s references",
    (keyword) => {
      const payload = payloadOf({
        $ref: "#/$defs/ChwalewikPage",
        $defs: {
          ChwalewikPage: {
            type: "object",
            properties: {
              page: {
                [keyword]: [{ type: "null" }, { $ref: "#/$defs/PageMetadata" }],
              },
              records: { $ref: "#/$defs/RecordList", title: "Records" },
              context: { $ref: "#/$defs/PageContext" },
            },
          },
          RecordList: {
            [keyword]: [{ $ref: "#/$defs/Records" }, { type: "null" }],
          },
          Records: {
            type: "array",
            items: { $ref: "#/$defs/ChwalewikRecord" },
          },
          ChwalewikRecord: {
            type: "object",
            properties: { record_id: { type: "string" } },
          },
          PageMetadata: {
            type: "object",
            properties: { printed_pages: { type: "array" } },
          },
          PageContext: { type: "object" },
        },
      });

      const fields = parseAnswerFormatPayload(payload);

      expect(fields).toEqual({
        arrays: ["records"],
        repeatables: ["page", "context"],
      });
    },
  );

  it("combines referenced properties with siblings and decodes local pointer tokens", () => {
    const payload = payloadOf({
      $ref: "#/$defs/answer",
      properties: {
        records: { title: "Records" },
        extra: {
          $ref: "#/$defs/field",
          anyOf: [{ type: "array" }, { type: "null" }],
        },
      },
      $defs: {
        answer: {
          type: "object",
          properties: {
            page: { type: "object" },
            records: { $ref: "#/$defs/rows~1items~0%20list/anyOf/0" },
          },
        },
        "rows/items~ list": { anyOf: [{ type: "array" }, { type: "string" }] },
        field: { description: "Optional field" },
      },
    });

    const fields = parseAnswerFormatPayload(payload);

    expect(fields).toEqual({
      arrays: ["records", "extra"],
      repeatables: ["page"],
    });
  });

  it.each([{ const: null }, { enum: [null] }])(
    "recognizes a null-only branch declared by %j",
    (nullBranch) => {
      const payload = payloadOf({
        type: "object",
        properties: { records: { anyOf: [nullBranch, { type: "array" }] } },
      });

      const fields = parseAnswerFormatPayload(payload);

      expect(fields).toEqual({ arrays: ["records"], repeatables: [] });
    },
  );

  it("does not follow cycles or guess which of several concrete choices is a list", () => {
    const payload = payloadOf({
      type: "object",
      properties: {
        recursive: { $ref: "#/$defs/A" },
        mixed: {
          anyOf: [{ type: "array" }, { type: "object" }, { type: "null" }],
        },
        malformed: { $ref: "#/$defs/%" },
        external: { $ref: "other.json#/$defs/Records" },
        records: { type: "array" },
      },
      $defs: {
        A: { $ref: "#/$defs/B" },
        B: { oneOf: [{ $ref: "#/$defs/A" }, { type: "null" }] },
      },
    });

    const fields = parseAnswerFormatPayload(payload);

    expect(fields).toEqual({
      arrays: ["records"],
      repeatables: ["recursive", "mixed", "malformed", "external"],
    });
  });

  it("falls back to typing for a cyclic root reference", () => {
    const payload = payloadOf({ $ref: "#" });

    const fields = parseAnswerFormatPayload(payload);

    expect(fields).toBeNull();
  });

  it("keeps nested records out of both listings", () => {
    const parsed = parseAnswerFormatPayload(
      payloadOf({
        type: "object",
        properties: {
          outer: {
            type: "array",
            items: {
              type: "object",
              properties: {
                inner: { type: "array", items: { type: "string" } },
              },
            },
          },
        },
      }),
    );
    expect(parsed!.arrays).toEqual(["outer"]);
    expect(parsed!.repeatables).toEqual([]);
  });

  it("accepts a root object with no properties as an empty listing", () => {
    expect(parseAnswerFormatPayload(payloadOf({ type: "object" }))).toEqual({
      arrays: [],
      repeatables: [],
    });
    expect(
      parseAnswerFormatPayload(payloadOf({ type: "object", properties: {} })),
    ).toEqual({ arrays: [], repeatables: [] });
  });

  it("ignores empty-string property names so they do not collide with the none option", () => {
    expect(
      parseAnswerFormatPayload(
        payloadOf({
          type: "object",
          properties: {
            "": { type: "array", items: { type: "string" } },
            entities: { type: "array", items: { type: "object" } },
            title: { type: "string" },
          },
        }),
      ),
    ).toEqual({
      arrays: ["entities"],
      repeatables: ["title"],
    });
  });

  it("returns null for anything that is not a readable answer format", () => {
    expect(parseAnswerFormatPayload(null)).toBeNull();
    expect(parseAnswerFormatPayload(undefined)).toBeNull();
    expect(parseAnswerFormatPayload("not an object")).toBeNull();
    expect(parseAnswerFormatPayload({})).toBeNull();
    expect(parseAnswerFormatPayload({ value: 5 })).toBeNull();
    expect(parseAnswerFormatPayload({ value: "{not json" })).toBeNull();
    expect(parseAnswerFormatPayload(payloadOf([]))).toBeNull();
    expect(parseAnswerFormatPayload(payloadOf({ type: "array" }))).toBeNull();
    expect(
      parseAnswerFormatPayload(payloadOf({ type: "object", properties: [] })),
    ).toBeNull();
  });
});
