import { describe, expect, it } from "vitest";

import {
  CARD_TEXT_BYTES,
  CARD_TEXT_VALUE_BYTES,
  cardTextLimit,
} from "./card-text";

describe("cardTextLimit", () => {
  it.each(["json.data", "json.raw", "json.schema"])(
    "reads %s whole for formatting or editing",
    (artifactType) => {
      expect(
        cardTextLimit({
          artifact_id: "00000000-0000-4000-8000-000000000001",
          artifact_type: artifactType,
          schema_version: 1,
        }),
      ).toBe(CARD_TEXT_VALUE_BYTES);
    },
  );

  it("keeps a head-only read for ordinary JSON-shaped artifacts", () => {
    expect(
      cardTextLimit({
        artifact_id: "00000000-0000-4000-8000-000000000002",
        artifact_type: "example.metadata",
        schema_version: 1,
      }),
    ).toBe(CARD_TEXT_BYTES);
  });
});
