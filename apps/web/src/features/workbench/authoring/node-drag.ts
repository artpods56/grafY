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

/** A Task's whole assembly carried from the Nodes tab: placed wired. */
export const ASSEMBLY_DRAG_DATA_TYPE = "application/x-grafy-assembly";

export interface AssemblyDrag {
  readonly task: string;
  /** The engine picked per service slot, as the Nodes tab showed it. */
  readonly engines: Readonly<Record<string, string>>;
}

export function writeAssemblyDrag(
  dataTransfer: DataTransfer,
  drag: AssemblyDrag,
) {
  dataTransfer.setData(ASSEMBLY_DRAG_DATA_TYPE, JSON.stringify(drag));
  dataTransfer.effectAllowed = "copy";
}

export function isAssemblyDrag(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes(ASSEMBLY_DRAG_DATA_TYPE);
}

export function readAssemblyDrag(
  dataTransfer: DataTransfer,
): AssemblyDrag | null {
  const raw = dataTransfer.getData(ASSEMBLY_DRAG_DATA_TYPE);
  if (!raw) return null;
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return null;
    const { task, engines } = value as Partial<AssemblyDrag>;
    if (typeof task !== "string") return null;
    const picked: Record<string, string> = {};
    for (const [slot, id] of Object.entries(engines ?? {})) {
      if (typeof id === "string") picked[slot] = id;
    }
    return { task, engines: picked };
  } catch {
    return null;
  }
}
