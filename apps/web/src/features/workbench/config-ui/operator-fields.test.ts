import { expect, it } from "vitest";
import { nodeSpecFixture } from "../test-fixtures";
import { operatorFields } from "./operator-fields";
it("keeps page settings available for full-page virtual rasters", () => {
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
    tiff: { connected: true, artifactTypeKey: "image.virtual_raster@1" },
  });
  const direct = operatorFields(spec, {
    tiff: { connected: true, artifactTypeKey: "file.tiff@1" },
  });
  expect(nested).toMatchObject([
    { name: "scope", enumLabels: { "Whole TIFF page": "Whole area" } },
    { name: "page" },
  ]);
  expect(direct.map((f) => f.name)).toEqual(["scope", "page"]);
  expect(direct[0]).toMatchObject({
    title: "Area",
    enumLabels: { "Whole TIFF page": "Whole page" },
    group: "Exact position and connections",
    advanced: true,
  });
  expect(direct[1]?.title).toBe("Page (the first is 0)");
  expect(operatorFields(spec, undefined, "pane")[0]).not.toHaveProperty(
    "advanced",
  );
});
