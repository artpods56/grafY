import { expect, it } from "vitest";
import { nodeSpecFixture } from "../test-fixtures";
import { operatorFields } from "./operator-fields";
it("restores normal page settings when a selector is rewired from a window to a scan", () => {
  const spec = nodeSpecFixture({
    operator_id: "image.select_tiff_window",
    config_schema: {
      type: "object",
      properties: {
        scope: { type: "string", enum: ["Whole TIFF page", "Selected area"] },
        page: { type: "integer" },
      },
    },
  });
  const nested = operatorFields(spec, {
    tiff: { connected: true, artifactTypeKey: "image.tiff_window@1" },
  });
  const direct = operatorFields(spec, {
    tiff: { connected: true, artifactTypeKey: "file.tiff@1" },
  });
  expect(nested).toMatchObject([
    { name: "scope", enumLabels: { "Whole TIFF page": "Whole area" } },
  ]);
  expect(direct.map((f) => f.name)).toEqual(["scope", "page"]);
  expect(direct[0]?.enumLabels).toBeUndefined();
});
