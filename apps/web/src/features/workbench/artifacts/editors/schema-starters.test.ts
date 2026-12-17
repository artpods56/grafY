import { describe, expect, it } from "vitest";

import {
  classifySchemaText,
  serializeSchemaDraft,
  validateSchemaDraft,
} from "./schema-editor-reducer";
import { SCHEMA_STARTERS } from "./schema-starters";

describe("SCHEMA_STARTERS", () => {
  for (const starter of SCHEMA_STARTERS) {
    it(`${starter.id} classifies as structured, validates, and round-trips`, () => {
      const result = classifySchemaText(starter.schemaText);
      expect(result.kind).toBe("structured");
      if (result.kind !== "structured") throw new Error("Expected fields");
      expect(validateSchemaDraft(result.draft).size).toBe(0);
      expect(JSON.parse(serializeSchemaDraft(result.draft))).toEqual(
        JSON.parse(starter.schemaText),
      );
    });
  }
});
