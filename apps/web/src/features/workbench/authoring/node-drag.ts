import type { NodeSpec } from "@/lib/api";

import { catalogNodeKey } from "./node-catalog";

/** A catalog node carried from the Nodes tab onto the canvas. */
export const NODE_DRAG_DATA_TYPE = "application/x-grafy-node";

export function writeNodeDrag(dataTransfer: DataTransfer, spec: NodeSpec) {
  dataTransfer.setData(NODE_DRAG_DATA_TYPE, catalogNodeKey(spec));
  dataTransfer.effectAllowed = "copy";
}

/** Readable during dragover, when a drag's data is still hidden. */
export function isNodeDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(NODE_DRAG_DATA_TYPE);
}

/** The carried node, looked up in the catalog the canvas places from. */
export function readNodeDrag(
  dataTransfer: DataTransfer,
  nodes: readonly NodeSpec[],
): NodeSpec | null {
  const key = dataTransfer.getData(NODE_DRAG_DATA_TYPE);
  if (!key) return null;
  return nodes.find((spec) => catalogNodeKey(spec) === key) ?? null;
}
