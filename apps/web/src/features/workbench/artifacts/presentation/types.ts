import type * as React from "react";

import type { ArtifactPreviewKind, ArtifactRef } from "@/lib/api";

import type { ArtifactViewerInteractionContext } from "../artifact-interactions";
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

/**
 * What a pane asks a presentation to draw. Review's reading, compare, and
 * failure states stay in the panes; these fields are the ones a viewer needs
 * in order to keep editing, drafting, and focus once it is hosted there.
 */
export interface ArtifactPaneRendererProps {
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
}

export interface ArtifactPresentationEntry extends ArtifactPresentationMetadata {
  readonly PaneRenderer: React.ComponentType<ArtifactPaneRendererProps>;
}
