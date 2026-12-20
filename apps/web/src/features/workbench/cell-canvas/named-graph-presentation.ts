import type { CellPort } from "./cell-model";
import type { NamedGraphSummary } from "./named-graph-projection";

/** Local presentation of one named boundary, never part of a saved document. */
export interface NamedGraphPresentation {
  readonly collapsed: boolean;
  readonly active: boolean;
  readonly isolated: boolean;
  readonly canRun: boolean;
  readonly canCopyLink: boolean;
  readonly summary: NamedGraphSummary;
  readonly onRun: () => void;
  readonly onToggleIsolate: () => void;
  readonly onToggleCollapsed: () => void;
  readonly onCopyLink: () => void;
  readonly portTypeLabel: (port: CellPort) => string;
}
