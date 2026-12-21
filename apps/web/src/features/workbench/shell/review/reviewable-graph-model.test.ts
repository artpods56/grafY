import { it, expect } from "vitest";
import type { ArtifactTypeSpec } from "@/lib/api";
import { createWorkflowNodeData } from "../../authoring/types";
import { nodeSpecFixture, artifactPortFixture } from "../../test-fixtures";
import {
  graphReviewableOutputs,
  reviewableSteps,
} from "./reviewable-graph-model";

it.each([
  ["image.select_tiff_window", 1, "window", "tiff", false],
  ["ocr.split_tiff_windows", 2, "windows", "tiff", false],
  ["ocr.split_tiff_windows", 1, "regions", "tiff", true],
  ["image.preprocess", 1, "raster", "tiff", true],
  ["table.read", 1, "table", "table", true],
] as const)(
  "Review eligibility for %s@%i",
  (operator_id, operator_version, name, preview_kind, eligible) => {
    const key = { id: "test.output", schema_version: 1 };
    const artifact: ArtifactTypeSpec = {
      key,
      preview_kind,
      title: "Output",
      authorable: false,
      bundle: { format: "inline-json", version: 1 },
      export_formats: [],
      field_projections: [],
      payload_schema: {},
    };
    const spec = nodeSpecFixture({
      operator_id,
      operator_version,
      outputs: [
        artifactPortFixture({ name, direction: "output", artifact_type: key }),
      ],
    });
    const nodes = [
      {
        id: "step",
        position: { x: 0, y: 0 },
        data: createWorkflowNodeData(spec),
      },
    ];

    const outputs = graphReviewableOutputs(nodes, [], [artifact]);

    expect(outputs.length).toBe(eligible ? 1 : 0);
    expect(reviewableSteps(nodes, [])).toHaveLength(1);
  },
);
