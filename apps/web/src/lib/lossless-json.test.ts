import { describe, expect, it } from "vitest";

import {
  jsonNumberError,
  parseLosslessJson,
  stringifyLosslessJson,
} from "./lossless-json";

describe("stored JSON numbers", () => {
  it("reports excessive nesting even for values parsed outside the editor", () => {
    const value = JSON.parse("[".repeat(15000) + "0" + "]".repeat(15000));

    const error = jsonNumberError(value);

    expect(error).toContain("JSON is nested too deeply");
  });

  it("keeps the original tokens among ordinary numbers, escaped strings and number-like keys", () => {
    const text = String.raw`{"2":1,"id":9007199254740993,"quoted":"\"9007199254740993\"","values":[0,-9.007199254740993E+15,3,9007199254740993.00]}`;

    const parsed = parseLosslessJson(text);
    const saved = stringifyLosslessJson(parsed);

    expect(saved).toBe(text);
  });

  it("does not mistake user data for a number marker", () => {
    const original =
      '{"source":"123","__proto__":{"source":"9007199254740993"},"id":9007199254740993}';

    const saved = stringifyLosslessJson(parseLosslessJson(original));

    expect(saved).toBe(original);
  });

  it("matches the token at its original path despite changes in key order", () => {
    const original = parseLosslessJson('{"a":1,"ids":[9007199254740993]}');
    const changed = parseLosslessJson('{"ids":[9007199254740993],"a":2}');

    const error = jsonNumberError(changed, original);

    expect(error).toBeNull();
  });

  it.each([
    '{"ids":[9007199254740992]}',
    '{"ids":[9007199254740993.0]}',
    '{"ids":[0,9007199254740993]}',
    '{"ids":[9007199254740993],"copy":9007199254740993}',
    '{"ids":{"0":9007199254740993}}',
  ])("rejects a new or changed unsafe token in %s", (text) => {
    const original = parseLosslessJson('{"ids":[9007199254740993]}');

    const error = jsonNumberError(parseLosslessJson(text), original);

    expect(error).toContain("safe range");
  });

  it("keeps invalid JSON invalid", () => {
    const malformed = '{"id":09007199254740993}';

    expect(() => parseLosslessJson(malformed)).toThrow(SyntaxError);
  });

  it("never writes a non-finite value as null", () => {
    const value = { rows: [{ id: Infinity }] };

    expect(() => stringifyLosslessJson(value)).toThrow(/finite/);
  });
});
