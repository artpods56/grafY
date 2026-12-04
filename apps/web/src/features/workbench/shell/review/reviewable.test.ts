import { describe, expect, it } from "vitest";

import type { ArtifactTypeSpec } from "@/lib/api";

import {
  defaultReviewTarget,
  isReviewableType,
  parseTypeKey,
  reviewableOutputs,
} from "./reviewable";

function spec(id: string, preview_kind: string): ArtifactTypeSpec {
  return {
    key: { id, schema_version: 1 },
    preview_kind,
  } as unknown as ArtifactTypeSpec;
}

const TYPES = [
  spec("scalar.text", "text"),
  spec("geo.map", "map"),
  spec("image.raster", "image"),
];

describe("reviewable outputs", () => {
  it("reads a type key and knows which kinds Review reads", () => {
    expect(parseTypeKey("scalar.text@1")).toEqual({
      id: "scalar.text",
      schema_version: 1,
    });
    expect(parseTypeKey("nope")).toBeNull();
    expect(isReviewableType(parseTypeKey("scalar.text@1"), TYPES)).toBe(true);
    expect(isReviewableType(parseTypeKey("geo.map@1"), TYPES)).toBe(false);
    expect(isReviewableType(parseTypeKey("unknown@1"), TYPES)).toBe(false);
  });

  it("lists them in step order and picks the default target", () => {
    const outputs = reviewableOutputs(
      [
        {
          id: "a",
          title: "Read document",
          outputs: [
            {
              name: "text",
              title: "Transcription",
              type: parseTypeKey("scalar.text@1"),
            },
            { name: "map", title: "Places", type: parseTypeKey("geo.map@1") },
          ],
        },
        {
          id: "b",
          title: "Crop",
          outputs: [
            {
              name: "img",
              title: "Crops",
              type: parseTypeKey("image.raster@1"),
            },
          ],
        },
      ],
      TYPES,
    );
    expect(outputs.map((output) => `${output.nodeId}:${output.port}`)).toEqual([
      "a:text",
      "b:img",
    ]);
    expect(defaultReviewTarget(outputs, null, (id) => id === "b")?.nodeId).toBe(
      "b",
    );
    expect(
      defaultReviewTarget(outputs, { nodeId: "a", port: "text" }, () => false)
        ?.port,
    ).toBe("text");
    expect(defaultReviewTarget(outputs, null, () => false)?.nodeId).toBe("a");
    expect(defaultReviewTarget([], null, () => true)).toBeNull();
  });
});
