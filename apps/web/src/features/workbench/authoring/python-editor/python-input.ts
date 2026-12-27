import type {
  ArtifactTypeKey,
  PythonAddInputRequest,
} from "@/lib/api/contract";
import {
  wouldCreateWorkflowCycle,
  mappedInputPortsForNode,
} from "../graph-authoring";
import {
  effectivePortShape,
  resolvedPortArtifactType,
  workflowNodeIsSupported,
  type WorkflowNode,
  type WorkflowEdge,
} from "../types";
import type { AuthoredGraphDocument } from "../graph-document";

export const PYTHON_OPERATOR = "python.execute";
// targetPortId escapes every single colon. Only a double colon can begin a plug.
export const ADD_PYTHON_INPUT = ":python-add-input";
export type AddPythonInput = (
  nodeId: string,
  input: PythonAddInputRequest,
) => void;

// Mirrors supported_python_artifact_types() in grafy_core.code.annotations.
const types = new Set([
  "scalar.text",
  "scalar.integer",
  "scalar.number",
  "scalar.boolean",
  "json.data",
  "table.data",
  "text.markdown",
  "html.page",
  "image.raster",
  "geo.feature_collection",
  "file.blob",
  "file.csv",
  "file.txt",
  "file.json",
  "file.xlsx",
  "file.pdf",
  "file.geojson",
  "file.gpkg",
  "file.tiff",
  "file.png",
  "file.jpeg",
  "file.webp",
  "file.bmp",
]);

export function supportsPythonType(type: ArtifactTypeKey) {
  return type.schema_version === 1 && types.has(type.id);
}

export function pythonEdgeInput(
  source: WorkflowNode,
  sourcePort: string,
  target: string,
  edges: readonly WorkflowEdge[],
  origins: AuthoredGraphDocument["origins"],
): PythonAddInputRequest | null {
  const port = source.data.spec.outputs.find((p) => p.name === sourcePort);
  if (
    !workflowNodeIsSupported(source.data) ||
    port?.direction !== "output" ||
    port.kind !== "artifact"
  )
    return null;
  const type = resolvedPortArtifactType(port, source.data.artifactTypeBindings);
  if (
    !type ||
    !supportsPythonType(type) ||
    wouldCreateWorkflowCycle(source.id, target, edges)
  )
    return null;
  const mappedInputPorts = mappedInputPortsForNode(
    source.id,
    edges,
    false,
    origins,
  );
  return {
    name_hint: port.name || port.title || "value",
    artifact_type: type,
    shape: effectivePortShape({ ...source.data, mappedInputPorts }, port),
    required: true,
    connect_from: {
      from_node: source.id,
      from_port: port.name,
      collection_mode: "direct",
      conversion_path: [],
    },
  };
}
