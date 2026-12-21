import type { NodeSpec } from "@/lib/api";

/** A zone or outline row may be run without changing the canvas selection. */
export interface CanvasRunTarget {
  readonly definitionKey: string | null;
  readonly groupId: string;
  readonly nodeIds: readonly string[];
}

/** Items known from the document or the upstream output. Null means unknown. */
export interface LargeRun {
  readonly count: number | null;
  readonly engine: string;
}

/** The engine a key is for: its card, its title and its secret slot. */
export interface AddKeyTarget {
  readonly engineNodeId: string;
  readonly engineTitle: string;
  readonly secretName: string;
  readonly spec: NodeSpec;
}
