import { describe, expect, it } from "vitest";

import {
  CARD_TEXT_BYTES,
  CARD_TEXT_VALUE_BYTES,
  cardTextLimit,
} from "./card-text";

describe("cardTextLimit", () => {
  it("reads structured JSON whole so large extracts still pretty-print", () => {
    expect(
      cardTextLimit({
        artifact_id: "00000000-0000-4000-8000-000000000001",
        artifact_type: "json.data",
        schema_version: 1,
      }),
    ).toBe(CARD_TEXT_VALUE_BYTES);
  });

  it("keeps a head-only read for ordinary JSON-shaped artifacts", () => {
    expect(
      cardTextLimit({
        artifact_id: "00000000-0000-4000-8000-000000000002",
        artifact_type: "json.schema",
        schema_version: 1,
      }),
    ).toBe(CARD_TEXT_BYTES);
  });
});
