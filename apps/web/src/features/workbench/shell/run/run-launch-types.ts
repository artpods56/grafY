import type { NodeSpec } from "@/lib/api";

/** Pages known from the document or the upstream output; null = unknown. */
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
