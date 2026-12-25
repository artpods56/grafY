"use client";

import * as React from "react";
import type { useSWRConfig } from "swr";

import type { ArtifactRef } from "@/lib/api";
import { getArtifactGpkgLayers } from "@/lib/api/artifacts";
import type { PlacedLibraryItem } from "@/lib/api/library-folder-model";
import { saveUploadedArtifactToLibrary } from "@/lib/api/library";
import { uploadFile } from "@/lib/api/uploads";

import {
  GIS_COMPOSE_MAP_OPERATOR_ID,
  type XYPosition,
} from "../../../authoring/types";
import type { WorkflowNode } from "../../../execution/execution-plan";
import { libraryItemRef } from "../use-files-dialogs";
import type { ComposeMapOption } from "./AddGisLayerDialog";
import type { LibraryArtifactOption } from "./GisFileTab";
import {
  defaultMapTarget,
  isAcceptedForTab,
  type GisFileTab,
  type GisLayerTab,
  type GpkgLayerOption,
  type MapTarget,
} from "./gis-layer-reducer";

type MutateCache = ReturnType<typeof useSWRConfig>["mutate"];

export interface OpenGisLayerDialog {
  /** Where the layer was asked for, in world space; else the visible centre. */
  readonly at?: XYPosition | null;
  /** The selected Compose map step, which the layer then feeds by default. */
  readonly composeNodeId?: string | null;
  readonly initialTab?: GisLayerTab;
}

interface GisLayerRequest {
  readonly isOpen: boolean;
  readonly at: XYPosition | null;
  readonly initialTab: GisLayerTab;
  readonly initialMapTarget: MapTarget | undefined;
}

const CLOSED: GisLayerRequest = {
  isOpen: false,
  at: null,
  initialTab: "geojson",
  initialMapTarget: undefined,
};

/**
 * The "Add map layer" dialog's request and everything it reads: the open state,
 * the upload and GeoPackage layer requests, the Library files and the open
 * Graph's maps. The dialog aborts the requests it started when it closes.
 */
export function useGisLayerDialog({
  workspaceId,
  nodes,
  libraryItems: placedItems,
  mutateCache,
}: {
  readonly workspaceId: string;
  /** The open Graph's steps, for the maps a layer can feed. */
  readonly nodes: readonly WorkflowNode[];
  /** The `["library-tree", workspaceId]` items; undefined while loading. */
  readonly libraryItems: readonly PlacedLibraryItem[] | undefined;
  readonly mutateCache: MutateCache;
}) {
  const [request, setRequest] = React.useState<GisLayerRequest>(CLOSED);

  const composeMaps = React.useMemo<readonly ComposeMapOption[]>(() => {
    const maps = nodes.filter(
      (node) => node.data.spec.operator_id === GIS_COMPOSE_MAP_OPERATOR_ID,
    );
    // Map steps have no names of their own: number them when there are several.
    return maps.map((node, index) => ({
      id: node.id,
      title:
        maps.length > 1
          ? `${node.data.spec.title} ${index + 1}`
          : node.data.spec.title,
    }));
  }, [nodes]);

  const libraryItems = React.useMemo<readonly LibraryArtifactOption[]>(
    () =>
      (placedItems ?? []).map((item) => ({
        ref: libraryItemRef(item),
        name: item.name,
      })),
    [placedItems],
  );

  const upload = React.useCallback(
    async (
      file: File,
      signal: AbortSignal,
      tab: GisFileTab,
    ): Promise<ArtifactRef> => {
      const uploaded = await uploadFile(workspaceId, file, signal);
      if (!uploaded.artifact_id || !uploaded.artifact_type) {
        throw new Error(
          `Upload of ${file.name} completed without an artifact.`,
        );
      }
      // An upload names its type as `id@version`.
      const [type = "", version] = uploaded.artifact_type.split("@");
      const ref: ArtifactRef = {
        artifact_id: uploaded.artifact_id,
        artifact_type: type,
        schema_version: Number(version),
      };
      // A file the tab cannot use stays out of the Library; the dialog says so.
      if (!isAcceptedForTab(ref, tab)) return ref;
      signal.throwIfAborted();
      const item = await saveUploadedArtifactToLibrary(workspaceId, {
        artifact_id: uploaded.artifact_id,
        original_filename: uploaded.filename || file.name,
      });
      void mutateCache(["library-tree", workspaceId]);
      return libraryItemRef(item);
    },
    [mutateCache, workspaceId],
  );

  // Stable: the dialog reloads the layers whenever this function changes.
  const loadGpkgLayers = React.useCallback(
    async (
      artifactId: string,
      signal: AbortSignal,
    ): Promise<readonly GpkgLayerOption[]> => {
      const response = await getArtifactGpkgLayers(workspaceId, artifactId, {
        signal,
      });
      return response.layers.map((layer) => ({
        name: layer.name,
        title: layer.title,
        geometryType: layer.geometry_type,
        featureCount: layer.feature_count,
        crs: layer.crs,
        readable: layer.readable,
      }));
    },
    [workspaceId],
  );

  const open = React.useCallback(
    ({
      at = null,
      composeNodeId = null,
      initialTab = "geojson",
    }: OpenGisLayerDialog = {}) => {
      setRequest({
        isOpen: true,
        at,
        initialTab,
        initialMapTarget: defaultMapTarget(
          composeMaps.map((map) => map.id),
          composeNodeId,
        ),
      });
    },
    [composeMaps],
  );
  // The rest of the request stays while the dialog animates out.
  const close = React.useCallback(
    () => setRequest((current) => ({ ...current, isOpen: false })),
    [],
  );

  return {
    ...request,
    open,
    close,
    composeMaps,
    libraryItems,
    uploadFile: upload,
    loadGpkgLayers,
  };
}

export type GisLayerDialog = ReturnType<typeof useGisLayerDialog>;
