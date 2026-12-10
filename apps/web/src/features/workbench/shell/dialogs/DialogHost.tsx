"use client";

import * as React from "react";

import type { NodeSpec, RunEdgeCollectionMode } from "@/lib/api";

import { ArtifactFolderDropDialog } from "../../artifacts/ArtifactFolderDropDialog";
import type { ArtifactDropPayload } from "../../artifacts/artifact-drop";
import { ArtifactEditorDialog } from "../../artifacts/editors/ArtifactEditorDialog";
import { typesFromDisabledPacks } from "../../artifacts/editors/registry";
import type { ArtifactEditorSession } from "../../artifacts/editors/types";
import {
  NodeLivePreviewModal,
  type NodeLivePreviewTarget,
} from "../../artifacts/NodeLivePreviewModal";
import { SelectionLinkDialog } from "../../artifacts/selection-links/SelectionLinkDialog";
import {
  ConnectionRouteDialog,
  type PendingConnectionRoute,
} from "../../authoring/ConnectionRouteDialog";
import {
  connectionRouteSelection,
  type ConnectionRoute,
} from "../../authoring/connection-routes";
import type {
  GraphConnection,
  WorkflowEdgeUpdate,
} from "../../authoring/types";
import {
  ConvertSchemaBuilderDialog,
  type ConvertSchemaBuilderDialogProps,
} from "./ConvertSchemaBuilderDialog";
import { DialogBoundary } from "./DialogBoundary";
import { NodeSelector } from "../../config-ui/NodeSelector";

type NodeSelectorRegistry = React.ComponentProps<
  typeof NodeSelector
>["registry"];
type ArtifactEditorDialogProps = React.ComponentProps<
  typeof ArtifactEditorDialog
>;

export interface DialogHostProps {
  workspaceId: string;
  projectId: string | null;
  graphId: string | null;
  /** The node catalog, or null until it loads (the node selector waits). */
  registry: NodeSelectorRegistry | null;
  /** Whether this person may add to the open Graph now, and why not. */
  canInsert: boolean;
  insertDisabledReason: string | undefined;
  onManagePacks: (() => void) | undefined;

  libraryOpen: boolean;
  onLibraryOpenChange: (open: boolean) => void;
  onAddCatalogNode: (spec: NodeSpec) => void;

  artifactEditor: ArtifactEditorSession | null;
  onArtifactEditorSaved: ArtifactEditorDialogProps["onSaved"];
  onCloseArtifactEditor: () => void;
  schemaBuilderConversion?: ConvertSchemaBuilderDialogProps;

  selectionLinks: React.ComponentProps<typeof SelectionLinkDialog>;

  livePreviewTarget: NodeLivePreviewTarget | null;
  onCloseLivePreview: () => void;

  folderDrop: React.ComponentProps<typeof ArtifactFolderDropDialog>["pending"];
  onPlaceFolderDropGroups: (groups: readonly ArtifactDropPayload[]) => void;
  onCloseFolderDrop: () => void;

  pendingConnectionRoute: PendingConnectionRoute | null;
  onUpdateEdge: (edgeId: string, update: WorkflowEdgeUpdate) => void;
  onAddWorkflowEdge: (
    connection: GraphConnection,
    collectionMode: RunEdgeCollectionMode,
    route: ConnectionRoute,
  ) => void;
  onCloseConnectionRoute: () => void;
}

/** The workbench's dialogs, rendered from props in one place. */
export function DialogHost({
  workspaceId,
  projectId,
  graphId,
  registry,
  canInsert,
  insertDisabledReason,
  onManagePacks,
  libraryOpen,
  onLibraryOpenChange,
  onAddCatalogNode,
  artifactEditor,
  onArtifactEditorSaved,
  onCloseArtifactEditor,
  schemaBuilderConversion,
  selectionLinks,
  livePreviewTarget,
  onCloseLivePreview,
  folderDrop,
  onPlaceFolderDropGroups,
  onCloseFolderDrop,
  pendingConnectionRoute,
  onUpdateEdge,
  onAddWorkflowEdge,
  onCloseConnectionRoute,
}: DialogHostProps) {
  // "Write text or a table…" offers no type only switched-off Packs use.
  const hiddenTypeKeys = React.useMemo(
    () => (registry ? typesFromDisabledPacks(registry) : undefined),
    [registry],
  );
  const chooseConnectionRoute = (route: ConnectionRoute) => {
    if (!pendingConnectionRoute) return;
    const refineEdgeId = pendingConnectionRoute.refineEdgeId;
    if (refineEdgeId) {
      // Connect-first: the edge exists, and the chosen feed refines it.
      const selection = connectionRouteSelection(route);
      onUpdateEdge(refineEdgeId, {
        route: {
          projection: selection.projection
            ? { path: [...selection.projection.path] }
            : undefined,
          conversionPath: selection.conversionPath.map((conversion) => ({
            id: conversion.id,
            version: conversion.version,
          })),
        },
      });
      return;
    }
    onAddWorkflowEdge(
      pendingConnectionRoute.connection,
      pendingConnectionRoute.collectionMode,
      route,
    );
  };

  return (
    <>
      {registry ? (
        <DialogBoundary
          name="node selector"
          open={libraryOpen}
          onClose={() => onLibraryOpenChange(false)}
        >
          <NodeSelector
            open={libraryOpen}
            registry={registry}
            activeGraphId={graphId}
            canInsert={canInsert}
            insertDisabledReason={insertDisabledReason}
            onOpenChange={onLibraryOpenChange}
            onAddNode={(spec) => onAddCatalogNode(spec)}
            onManagePacks={onManagePacks}
          />
        </DialogBoundary>
      ) : null}

      <DialogBoundary
        name="artifact editor"
        open={artifactEditor !== null}
        onClose={onCloseArtifactEditor}
      >
        <ArtifactEditorDialog
          session={artifactEditor}
          workspaceId={workspaceId}
          artifactTypes={registry?.artifact_types ?? []}
          hiddenTypeKeys={hiddenTypeKeys}
          onSaved={onArtifactEditorSaved}
          onClose={onCloseArtifactEditor}
        />
      </DialogBoundary>

      {schemaBuilderConversion ? (
        <DialogBoundary
          name="schema builder conversion dialog"
          open={schemaBuilderConversion.open}
          onClose={schemaBuilderConversion.onClose}
        >
          <ConvertSchemaBuilderDialog {...schemaBuilderConversion} />
        </DialogBoundary>
      ) : null}

      <DialogBoundary
        name="selection link dialog"
        open={selectionLinks.editor.phase === "editing"}
        onClose={() => selectionLinks.dispatch({ type: "cancelled" })}
      >
        <SelectionLinkDialog
          editor={selectionLinks.editor}
          cards={selectionLinks.cards}
          fields={selectionLinks.fields}
          dispatch={selectionLinks.dispatch}
        />
      </DialogBoundary>

      <DialogBoundary
        name="live preview"
        open={livePreviewTarget !== null}
        onClose={onCloseLivePreview}
      >
        <NodeLivePreviewModal
          open={livePreviewTarget !== null}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) onCloseLivePreview();
          }}
          workspaceId={workspaceId}
          projectId={projectId}
          graphId={graphId}
          target={livePreviewTarget}
        />
      </DialogBoundary>

      <DialogBoundary
        name="folder drop dialog"
        open={folderDrop !== null}
        onClose={onCloseFolderDrop}
      >
        <ArtifactFolderDropDialog
          pending={folderDrop}
          onPlaceAll={() => onPlaceFolderDropGroups(folderDrop?.groups ?? [])}
          onPlaceGroup={(group) => onPlaceFolderDropGroups([group])}
          onClose={onCloseFolderDrop}
        />
      </DialogBoundary>

      <DialogBoundary
        name="connection route dialog"
        open={pendingConnectionRoute !== null}
        onClose={onCloseConnectionRoute}
      >
        <ConnectionRouteDialog
          pendingRoute={pendingConnectionRoute}
          onSelect={chooseConnectionRoute}
          onClose={onCloseConnectionRoute}
        />
      </DialogBoundary>
    </>
  );
}
