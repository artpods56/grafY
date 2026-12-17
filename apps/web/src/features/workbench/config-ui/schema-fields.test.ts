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
