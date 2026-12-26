import type { CellPort } from "./cell-model";
import type { NamedGraphSummary } from "./named-graph-projection";

/**
 * What a person can do with a Graph from its frame, and how it is shown on this
 * device. Never part of the document. Every action is one callback, and an action
 * without one is not offered.
 */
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
  readonly onHide?: () => void;
  /** Arrange the inside of this frame only. */
  readonly onTidyUp?: () => void;
  readonly onRename?: (name: string) => void;
  /** `#rrggbb`, as the document stores it. */
  readonly onColorChange?: (color: string) => void;
  /** Take the frame away and leave its members on the canvas. */
  readonly onDissolve?: () => void;
  /** Take the frame away with everything in it. */
  readonly onDelete?: () => void;
  /**
   * Why the Graph can be neither dissolved nor deleted while something calls it
   * (`graphDeleteRefusal`), or null.
   */
  readonly deleteRefusal?: string | null;
  /** Show the step that keeps the Graph from being called. */
  readonly onShowStep?: (nodeId: string) => void;
  readonly portTypeLabel: (port: CellPort) => string;
}
