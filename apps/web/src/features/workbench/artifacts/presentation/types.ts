import type * as React from "react";

import type {
  ArtifactPreviewKind,
  ArtifactRef,
  GraphDefinition,
  NodeRegistry,
} from "@/lib/api";

import type { WorkflowNodeSecretStatuses } from "../../authoring/node-secrets";
import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import type { ArtifactViewerInteractionContext } from "../artifact-interactions";
import type { ResultOrigin } from "../recognition-history";
import type { GeoMapEditOverlay } from "../geo-map/edit-overlay";
import type { ArtifactPresentationMetadata } from "./metadata";

export type {
  ArtifactCardLayoutPolicy,
  ArtifactPresentationMetadata,
  SelectionLinkCapability,
} from "./metadata";
export {
  ARTIFACT_PRESENTATION_METADATA,
  FILE_FALLBACK_METADATA,
  NO_SELECTION_LINKS,
  REVIEWABLE_PREVIEW_KINDS,
  resolvePresentationMetadata,
  resolvePresentationMetadataByKind,
} from "./metadata";
export type {
  PaneChromeSlots,
  PaneInspectorModel,
  PaneToolGroup,
  PaneToolItem,
  PresentationSurface,
  ViewportPaginationModel,
  ViewportZoomModel,
} from "./chrome-types";

export type ReplaceArtifactResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "conflict" | "forbidden" | "missing";
    };

export interface ReplaceArtifactOptions {
  readonly expectedArtifactId?: string;
  readonly expectedCanvasKey?: string;
}

export interface ArtifactPaneEditScope {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly cardId: string;
}

/**
 * What a pane asks a presentation to draw. Review's reading, compare, and
 * failure states stay in the panes; these fields are the ones a viewer needs
 * in order to keep editing, drafting, and focus once it is hosted there.
 */
export interface ArtifactPaneRendererProps {
  readonly resultOrigin?: ResultOrigin;
  /** A sequence stays a sequence even when only one member remains. */
  readonly isSequence?: boolean;
  readonly sequenceRefs?: readonly ArtifactRef[];
  readonly workspaceId: string;
  readonly artifact: ArtifactRef;
  readonly previewKind: ArtifactPreviewKind;
  readonly title: string;
  readonly mode?: string | null;
  readonly interaction?: ArtifactViewerInteractionContext;
  readonly canEdit: boolean;
  readonly editing: boolean;
  readonly onEditingChange?: (editing: boolean) => void;
  readonly onSaveArtifact?: (nextRef: ArtifactRef) => void;
  /**
   * Scope identifying which canvas card this pane edits, used to isolate
   * unsaved drafts across cards and clean them up across project switches.
   */
  readonly editScope?: ArtifactPaneEditScope;
  /**
   * Set when the pane shows a card's own scalar artifact and the card can be
   * edited. What the presentation saves takes its place there, and the wires
   * stay, unless the card, permissions, or canvas changed meanwhile.
   */
  readonly onReplaceArtifact?: (
    nextRef: ArtifactRef,
    expectedArtifactId: string,
  ) => ReplaceArtifactResult;
  readonly onDraftChange?: (
    payload: Record<string, unknown>,
    dirty: boolean,
  ) => void;
  /** 2D keyboard shortcuts only fire when the pane is the one in front. */
  readonly active?: boolean;
  readonly onRequestOpenInStage?: () => void;
  /**
   * Pin editing for a decision queue. Map panes draw it; every other
   * presentation leaves it unused.
   */
  readonly mapEditOverlay?: GeoMapEditOverlay;
  /** Set when a Graph is open behind this pane, so its steps can run here. */
  readonly liveTools?: PaneLiveToolHost;
  /** Ordered visible columns saved on this pane, when it draws a table. */
  readonly visibleColumns?: readonly string[] | null;
  /** Persists a pane's ordered visible columns (`null` clears back to default). */
  readonly onVisibleColumnsChange?: (columns: readonly string[] | null) => void;
}

export type ToolSecretStatuses = Readonly<
  Record<string, Readonly<Record<string, WorkflowNodeSecretStatuses>>>
>;

/**
 * The Graph a pane can run one of its steps on, and the way back into the Stage
 * with what that step produced.
 *
 * Absent where a presentation is not hosted by something that owns a Graph — a
 * canvas card, a dialog — and a presentation runs no live tool then.
 */
export interface PaneLiveToolHost {
  readonly projectGraphs?: readonly GraphDefinition[];
  readonly secretStatusesRevision?: string;
  readonly secretStatusesByGraph?: ToolSecretStatuses;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly registry: NodeRegistry | null;
  readonly canStartRun: boolean;
  /** Shows one of the call's outputs in a pane to the right of this one. */
  readonly onOpenArtifactBeside: (ref: ArtifactRef, title?: string) => void;
}

/** The same Graph for a host that chooses its own pane to split — the queue. */
export type PaneLiveToolGraph = Omit<PaneLiveToolHost, "onOpenArtifactBeside">;

export interface ArtifactPresentationEntry extends ArtifactPresentationMetadata {
  readonly PaneRenderer: React.ComponentType<ArtifactPaneRendererProps>;
}
