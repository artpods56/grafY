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
import { withSectionFrames } from "./section-frames";
import {
  buildAgentCardsAndSurfaces,
  buildAnnotationCardsAndSurfaces,
  buildArtifactCardsAndSurfaces,
  type CellCardImages,
  type CellCardMetadata,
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
    cardOutputValues?: ReadonlyMap<
      string,
      { artifactTypeId: string; schemaVersion?: number; shape: "one" | "many" }
    >;
    pipeMetadataById?: ReadonlyMap<string, CellPipeMetadata>;
    /**
     * Pictures resolved for artifact cards, by card id. The caller owns the
     * URLs, so this adapter never names the API.
     */
    cardImages?: ReadonlyMap<string, CellCardImages>;
    /**
     * File names and sizes for artifact cards, by card id. Like
     * `cardImages`, the caller resolves them, so this adapter never reads
     * the Library.
     */
    cardMetadata?: ReadonlyMap<string, CellCardMetadata>;
    /** Workspace the live artifact renderers read, with `cardArtifacts`. */
    workspaceId?: string;
    cardArtifacts?: ReadonlyMap<string, ArtifactRef>;
    cardTiffTexts?: ReadonlyMap<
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
  const presentationCards = presentation?.cards ?? [];
  const presentationLinks = presentation?.links ?? [];
  const artifacts = buildArtifactCardsAndSurfaces(
    document,
    registry,
    operators.specsByNode,
    {
      cards: presentationCards,
      links: presentationLinks,
      cardOutputValues: options?.cardOutputValues,
      cardImages: options?.cardImages,
      cardMetadata: options?.cardMetadata,
      workspaceId: options?.workspaceId,
      cardArtifacts: options?.cardArtifacts,
      cardTiffTexts: options?.cardTiffTexts,
      nodeRunState: options?.nodeRunState,
    },
  );
  const annotations = buildAnnotationCardsAndSurfaces(
    presentation?.annotations ?? [],
  );

  const surfaceById = Object.fromEntries([
    ...operators.surfaces,
    ...agents.surfaces,
    ...artifacts.surfaces,
    ...annotations.surfaces,
  ]);
  const cards = withSectionFrames(
    [
      ...operators.cards,
      ...agents.cards,
      ...artifacts.cards,
      ...annotations.cards,
    ],
    surfaceById,
  );

  return {
    graph: {
      cards,
      pipes: buildCellPipes(
        document,
        presentationCards,
        presentationLinks,
        new Set(cards.map((card) => card.id)),
        {
          semantics,
          originLinks: options?.originLinks,
          pipeMetadataById: options?.pipeMetadataById,
        },
      ),
    },
    surfaceById,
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

export type { CellCardImages, CellCardMetadata } from "./cell-artifact-adapter";
export type {
  CellNodeRunState,
  CellNodeSecretState,
} from "./cell-operator-adapter";
export type { CellOriginLink, CellPipeMetadata } from "./cell-pipe-adapter";
