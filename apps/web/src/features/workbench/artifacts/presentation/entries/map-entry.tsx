"use client";

import { GeoMapArtifactRenderer } from "../../geo-map-artifact-renderer";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";

function MapPaneRenderer({
  artifact,
  mode,
  interaction,
  mapEditOverlay,
}: ArtifactPaneRendererProps) {
  return (
    <GeoMapArtifactRenderer
      artifact={{ artifact_id: artifact.artifact_id }}
      mode={mode === "raw" ? "raw" : "map"}
      interaction={interaction}
      autoLoad
      presentation="canvas"
      editOverlay={mapEditOverlay}
    />
  );
}

export const MAP_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("map"),
  PaneRenderer: MapPaneRenderer,
};
