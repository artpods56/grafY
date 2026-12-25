import { expect, it } from "vitest";

import { registryWithProjectGraphs } from "@/features/workbench/authoring/project-graphs";
import { cellGraphFromAuthoredDocument } from "@/features/workbench/cell-canvas/cell-document-adapter";

import { nodeFixtureRegistry } from "./canvas-nodes";
import { graphFramesDocument } from "./graph-frames";

it("shows a called Graph, one that cannot be called, and an empty one", () => {
  const { surfaceById } = cellGraphFromAuthoredDocument(
    graphFramesDocument,
    registryWithProjectGraphs(nodeFixtureRegistry, graphFramesDocument),
  );

  expect(surfaceById["graph:contact"]).toMatchObject({
    callerCount: 2,
    callability: [],
  });
  expect(surfaceById["graph:company"]).toMatchObject({
    callerCount: 0,
    callability: [{ kind: "external_config_input", nodeId: "company-extract" }],
  });
  expect(surfaceById["graph:idle"]).toMatchObject({ memberIds: [] });
});
