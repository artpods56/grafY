import { expect, it } from "vitest";

import { createWorkflowNodeData } from "../authoring/types";
import { nodeSpecFixture } from "../test-fixtures";
import { singleOutputRef } from "./single-input-ref";

const raster = {
  artifact_id: "processed",
  artifact_type: "image.virtual_raster",
  schema_version: 1,
};
const data = createWorkflowNodeData(
  nodeSpecFixture({ operator_id: "image.preprocess" }),
);
data.execution = { status: "succeeded" };
data.run = {
  node_id: "source",
  status: "succeeded",
  error: null,
  created_at: null,
  result_fingerprint: "result",
  outputs: [{ port: "raster", kind: "single", value: raster, artifacts: [] }],
};
const source = { id: "source", position: { x: 0, y: 0 }, data };

it("requires a room instance before authoring from a successful output", () => {
  const ref = singleOutputRef(source, "raster", {});

  expect(ref).toBeNull();
});

it("accepts a fresh instance when the room supplies no result fingerprint", () => {
  const ref = singleOutputRef(source, "raster", {
    source: { state: "fresh", last_result_fingerprint: null },
  });

  expect(ref).toEqual(raster);
});

it("rejects an unversioned output when the room identifies a specific result", () => {
  const run = { ...data.run!, result_fingerprint: null };
  const unversioned = { ...source, data: { ...data, run } };

  const ref = singleOutputRef(unversioned, "raster", {
    source: { state: "fresh", last_result_fingerprint: "result" },
  });

  expect(ref).toBeNull();
});

it("does not wire a one-item sequence as a single live output", () => {
  const value = {
    artifact_type: raster.artifact_type,
    schema_version: 1,
    item_refs: [raster],
    ordered: true,
    index_key: "order_index",
  };
  const run = {
    ...data.run!,
    outputs: [
      { port: "rasters", kind: "sequence" as const, value, artifacts: [] },
    ],
  };

  const ref = singleOutputRef(
    { ...source, data: { ...data, run } },
    "rasters",
    {
      source: { state: "fresh", last_result_fingerprint: "result" },
    },
  );

  expect(ref).toBeNull();
});
