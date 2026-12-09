import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
} from "../../authoring/project-graphs";
import type { ArtifactViewerNode } from "../../artifacts/artifact-viewer";
import {
  isServiceProviderNode,
  portIsService,
  type WorkflowNode,
} from "../../authoring/types";

import { samePaneSource, type PaneSourceOption } from "./PaneSourcePicker";
import type { PaneSource } from "./stage-types";

function isStageStep(node: WorkflowNode): boolean {
  const spec = node.data.spec;
  if (spec.role === "provider" || isServiceProviderNode(spec)) return false;
  return (
    spec.operator_id !== GRAPH_INPUT_OPERATOR_ID &&
    spec.operator_id !== GRAPH_OUTPUT_OPERATOR_ID
  );
}

/**
 * What a pane can switch to: each step's artifact outputs, each card, then
 * each step. Service ports and graph boundaries stay off the list.
 */
export function stageSourceOptions(input: {
  readonly nodes: readonly WorkflowNode[];
  readonly viewers: readonly ArtifactViewerNode[];
}): PaneSourceOption[] {
  const options: PaneSourceOption[] = [];
  for (const node of input.nodes) {
    if (!isStageStep(node)) continue;
    for (const port of node.data.spec.outputs) {
      if (portIsService(port)) continue;
      options.push({
        id: `output:${node.id}:${port.name}`,
        group: "outputs",
        label: port.title?.trim() || port.name,
        detail: node.data.spec.title,
        source: { kind: "output", nodeId: node.id, port: port.name },
      });
    }
  }
  for (const viewer of input.viewers) {
    options.push({
      id: `card:${viewer.id}`,
      group: "cards",
      label: viewer.data.title?.trim() || "Card",
      source: { kind: "card", cardId: viewer.id },
    });
  }
  for (const node of input.nodes) {
    if (!isStageStep(node)) continue;
    options.push({
      id: `node:${node.id}`,
      group: "steps",
      label: node.data.spec.title,
      source: { kind: "node", nodeId: node.id },
    });
  }
  return options;
}

/**
 * What a new split pane opens on: the next source not already on screen, else
 * any other source, else a copy of the pane that was split.
 */
export function complementaryPaneSource(
  current: PaneSource,
  options: readonly PaneSourceOption[],
  open: readonly PaneSource[],
): PaneSource {
  const unused = options.find(
    (option) =>
      !samePaneSource(option.source, current) &&
      !open.some((source) => samePaneSource(source, option.source)),
  );
  if (unused) return unused.source;
  const other = options.find(
    (option) => !samePaneSource(option.source, current),
  );
  return other?.source ?? current;
}
