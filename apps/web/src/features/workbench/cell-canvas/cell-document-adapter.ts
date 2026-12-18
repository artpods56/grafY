/**
 * The scene root: an authored graph document in, a cell graph out.
 *
 * Each card kind is built by the module that owns it — nodes by
 * `cell-operator-adapter`, agents, artifacts and annotations by
 * `cell-artifact-adapter`, connections by `cell-pipe-adapter` — and this module
 * only composes them in the order the canvas stacks its layers: nodes, agents,
 * artifact cards, then annotations underneath. It is also the adapters' public
 * face, so callers keep importing one module whatever the split looks like
 * inside.
 */
import type { ArtifactRef, NodeRegistry, SavedGraphDocument } from "@/lib/api";

import type { AuthoredGraphDocument } from "../authoring/graph-document";
import {
  resolveGraphSemantics,
  type ResolvedGraphSemantics,
} from "../authoring/graph-semantics";

import type { TableColumnFetchScope } from "../config-ui/table-columns";
import type {
  ArtifactCardSurfaceData,
  CellCardSurfaceData,
} from "./cell-contracts";
import type { CellGraph } from "./cell-model";
import { withSectionResizeFloors } from "./section-resize-floors";
import {
  buildAgentCardsAndSurfaces,
  buildAnnotationCardsAndSurfaces,
  buildViewerCardsAndSurfaces,
  type CellViewerImages,
  type CellViewerMetadata,
} from "./cell-artifact-adapter";
import {
  buildOperatorCardsAndSurfaces,
  type CellNodeRunState,
  type CellNodeSecretState,
} from "./cell-operator-adapter";
import {
  buildCellPipes,
  type CellOriginLink,
  type CellPipeMetadata,
} from "./cell-pipe-adapter";

export function cellGraphFromAuthoredDocument(
  document: AuthoredGraphDocument,
  registry: NodeRegistry,
  options?: {
    semantics?: ResolvedGraphSemantics;
    presentation?: SavedGraphDocument["presentation"] | null;
    nodeRunState?: Readonly<Record<string, CellNodeRunState>>;
    collapsedAppendices?: ReadonlySet<string>;
    configSections?: Readonly<
      Record<string, Readonly<Record<string, boolean>>>
    >;
    secrets?: CellNodeSecretState;
    /** Owners' link for an empty engine port. */
    engineSettingsHref?: string;
    originLinks?: readonly CellOriginLink[];
    viewerOutputValues?: ReadonlyMap<
      string,
      { artifactTypeId: string; schemaVersion?: number; shape: "one" | "many" }
    >;
    pipeMetadataById?: ReadonlyMap<string, CellPipeMetadata>;
    /**
     * Pictures resolved for artifact cards, by card id. The caller owns the
     * URLs, so this adapter never names the API.
     */
    viewerImages?: ReadonlyMap<string, CellViewerImages>;
    /**
     * File names and sizes for artifact cards, by card id. Like
     * `viewerImages`, the caller resolves them, so this adapter never reads
     * the Library.
     */
    viewerMetadata?: ReadonlyMap<string, CellViewerMetadata>;
    /** Workspace the live artifact renderers read, with `viewerArtifacts`. */
    workspaceId?: string;
    viewerArtifacts?: ReadonlyMap<string, ArtifactRef>;
    viewerTiffWindows?: ReadonlyMap<
      string,
      NonNullable<ArtifactCardSurfaceData["tiffWindow"]>
    >;
    viewerTiffTexts?: ReadonlyMap<
      string,
      NonNullable<ArtifactCardSurfaceData["tiffText"]>
    >;
    fingerprintsByNodeId?: Readonly<Record<string, string | null | undefined>>;
    cardTitlesById?: Readonly<Record<string, string | undefined>>;
    tableColumnScope?: TableColumnFetchScope | null;
    onOperatorConfigChange?: (
      nodeId: string,
      patch: Record<string, unknown>,
    ) => void;
  },
): { graph: CellGraph; surfaceById: Record<string, CellCardSurfaceData> } {
  const semantics =
    options?.semantics ?? resolveGraphSemantics(document, registry);
  const operators = buildOperatorCardsAndSurfaces(document, registry, {
    semantics,
    nodeRunState: options?.nodeRunState,
    collapsedAppendices: options?.collapsedAppendices,
    configSections: options?.configSections,
    secrets: options?.secrets,
    engineSettingsHref: options?.engineSettingsHref,
    fingerprintsByNodeId: options?.fingerprintsByNodeId,
    cardTitlesById: options?.cardTitlesById,
    tableColumnScope: options?.tableColumnScope,
    onOperatorConfigChange: options?.onOperatorConfigChange,
  });
  const agents = buildAgentCardsAndSurfaces(document);
  const presentation = options?.presentation ?? null;
  const viewers = presentation?.viewers ?? [];
  const presentationLinks = presentation?.links ?? [];
  const artifacts = buildViewerCardsAndSurfaces(
    document,
    registry,
    operators.specsByNode,
    {
      viewers,
      links: presentationLinks,
      viewerOutputValues: options?.viewerOutputValues,
      viewerImages: options?.viewerImages,
      viewerMetadata: options?.viewerMetadata,
      workspaceId: options?.workspaceId,
      viewerArtifacts: options?.viewerArtifacts,
      viewerTiffWindows: options?.viewerTiffWindows,
      viewerTiffTexts: options?.viewerTiffTexts,
      nodeRunState: options?.nodeRunState,
    },
  );
  const annotations = buildAnnotationCardsAndSurfaces(
    presentation?.annotations ?? [],
  );

  const surfaces = new Map([
    ...operators.surfaces,
    ...agents.surfaces,
    ...artifacts.surfaces,
    ...annotations.surfaces,
  ]);
  const cards = withSectionResizeFloors(
    [
      ...operators.cards,
      ...agents.cards,
      ...artifacts.cards,
      ...annotations.cards,
    ],
    Object.fromEntries(surfaces),
  );

  return {
    graph: {
      cards,
      pipes: buildCellPipes(
        document,
        viewers,
        presentationLinks,
        new Set(cards.map((card) => card.id)),
        {
          semantics,
          originLinks: options?.originLinks,
          pipeMetadataById: options?.pipeMetadataById,
        },
      ),
    },
    surfaceById: Object.fromEntries(surfaces),
  };
}

export { annotationHexFromToken } from "./annotation-palette";
export { cellArtifactImageCells } from "./cell-artifact-adapter";
export { cellOriginFromWorld, snapPixelsToCell } from "./cell-adapter-shared";
export {
  graphCommandsFromCellAddPlug,
  graphCommandsFromCellConfigChange,
  graphCommandsFromCellDelete,
  graphCommandsFromCellDeleteForDocument,
  graphCommandsFromCellMoves,
  graphCommandsFromCellMovesForDocument,
  graphCommandsFromCellRemovePlug,
  graphCommandsFromCellResize,
  graphCommandsFromCellResizeForDocument,
} from "./cell-operator-adapter";
export { graphCommandsFromCellConnect } from "./cell-pipe-adapter";

export type {
  CellViewerImages,
  CellViewerMetadata,
} from "./cell-artifact-adapter";
export type {
  CellNodeRunState,
  CellNodeSecretState,
} from "./cell-operator-adapter";
export type { CellOriginLink, CellPipeMetadata } from "./cell-pipe-adapter";
