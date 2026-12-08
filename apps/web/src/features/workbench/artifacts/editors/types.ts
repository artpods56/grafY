import type { ComponentType } from "react";

import type { ArtifactRef, ArtifactTypeSpec } from "@/lib/api";

/**
 * Where the editor is mounted. A dialog draws a compact form; the Review
 * reading pane shows the artifact at reading size and expects an editor that
 * keeps that presentation instead of collapsing into a small form field.
 */
export type ArtifactEditorSurface = "dialog" | "reading";

export interface ArtifactEditorProps {
  workspaceId: string;
  artifactType: string;
  schemaVersion: number;
  /** Defaults to `"dialog"`. */
  surface?: ArtifactEditorSurface;
  initialPayload: Record<string, unknown>;
  saving?: boolean;
  error?: string | null;
  onSave: (nextPayload: Record<string, unknown>) => Promise<void> | void;
  onCancel: () => void;
  /** Live draft for switching Editor / Raw JSON without losing unsaved edits. */
  onDraftChange?: (nextPayload: Record<string, unknown>) => void;
}

export interface ArtifactEditorRegistration {
  typeKey: string;
  label: string;
  ownsViewToggle?: boolean;
  createDefaultPayload: () => Record<string, unknown>;
  Component: ComponentType<ArtifactEditorProps>;
}

export type ArtifactEditorIntent =
  | { kind: "create" }
  | { kind: "edit"; sourceRef: ArtifactRef }
  | { kind: "duplicate"; sourceRef: ArtifactRef };

export type ArtifactEditorSession =
  | { kind: "create"; position: { x: number; y: number } }
  | { kind: "edit"; cardId: string; sourceRef: ArtifactRef }
  | { kind: "duplicate"; sourceCardId: string; sourceRef: ArtifactRef };

export type AuthorableArtifactType = Pick<
  ArtifactTypeSpec,
  "key" | "title" | "authorable"
>;
