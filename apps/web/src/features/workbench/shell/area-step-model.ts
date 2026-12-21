import type { WorkflowNode } from "../authoring/types";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import type { AreaStepInput } from "../cell-canvas/cell-contracts";
import { singleInputRef, type ProducerStates } from "./single-input-ref";

export function areaStepInput(
  id: string,
  nodes: ReadonlyMap<string, WorkflowNode>,
  document: AuthoredGraphDocument,
  states: ProducerStates,
  pictures: ReadonlyMap<string, WorkflowNode>,
): AreaStepInput {
  const current = singleInputRef("tiff", id, nodes, document, states);
  if (current) return { kind: "scan", ref: current };
  if (document.origins.some((o) => o.to_node === id && o.to_port === "tiff"))
    return { kind: "several" };
  const edge = document.edges.find(
    (e) => e.to_node === id && e.to_port === "tiff" && e.enabled !== false,
  );
  const producer = edge && pictures.get(edge.from_node);
  if (!producer) return { kind: "none" };
  const source = {
    producerId: producer.id,
    producerTitle: producer.data.spec.title,
  };
  const retained = singleInputRef("tiff", id, pictures, document, "retained");
  if (retained) return { kind: "scan", ref: retained, outOfDate: source };
  return producer.data.run?.status === "succeeded"
    ? { kind: "several" }
    : { kind: "not-run", ...source };
}
