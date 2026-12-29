import type { ArtifactRef, CanvasOrigin } from "@/lib/api";

export const ARTIFACT_ORIGIN_EDGE_TYPE = "grafyArtifactOriginEdge";

type OriginCollectionMode = CanvasOrigin["collection_mode"];

interface ArtifactOriginEdgeData {
  originId: string;
  /** Slots supplied by this connection, including repeated references. */
  referenceIndexes?: readonly number[];
  /** A direct contribution shown without a saved card. */
  direct?: readonly ArtifactRef[];
  sourceNames?: readonly string[];
  collectionMode?: OriginCollectionMode;
  allowedCollectionModes?: readonly OriginCollectionMode[];
}

export interface ArtifactOriginEdge {
  id: string;
  type?: typeof ARTIFACT_ORIGIN_EDGE_TYPE;
  source: string;
  target: string;
  targetPort: string;
  targetPlug?: string | null;
  selected?: boolean;
  data: ArtifactOriginEdgeData;
}
