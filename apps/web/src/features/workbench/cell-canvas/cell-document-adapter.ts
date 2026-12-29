/**
 * The scene root: the Project's canvas in, a cell graph out.
 *
 * Each card kind is built by the module that owns it — nodes by
 * `cell-operator-adapter`, artifacts and notes by `cell-artifact-adapter`, Graph
 * frames by `cell-graph-adapter`, connections by `cell-pipe-adapter` — and this
 * module only composes them. Everything comes from the document; the options hold
 * what is live. It is also the adapters' public face, so callers keep importing
 * one module whatever the split looks like inside.
 */
import type { ArtifactRef, NodeRegistry } from "@/lib/api";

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
import {
  buildArtifactCardsAndSurfaces,
  buildNoteCardsAndSurfaces,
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

import { buildGraphFrameCards } from "./cell-graph-adapter";
import { directOriginCards } from "./direct-origin-cards";
import { withGraphFrames } from "./graph-frame-cards";

export function cellGraphFromAuthoredDocument(
  document: AuthoredGraphDocument,
  registry: NodeRegistry,
  options?: {
    semantics?: ResolvedGraphSemantics;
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
  const artifacts = buildArtifactCardsAndSurfaces(
    document,
    registry,
    operators.specsByNode,
    {
      cardOutputValues: options?.cardOutputValues,
      cardImages: options?.cardImages,
      cardMetadata: options?.cardMetadata,
      workspaceId: options?.workspaceId,
      cardArtifacts: options?.cardArtifacts,
      cardTiffTexts: options?.cardTiffTexts,
      nodeRunState: options?.nodeRunState,
    },
  );
  const notes = buildNoteCardsAndSurfaces(document.notes);
  const stepTitles = new Map(
    operators.cards.map((card) => [card.id, card.title]),
  );
  const frames = buildGraphFrameCards(
    document,
    registry,
    (nodeId) => stepTitles.get(nodeId) ?? nodeId,
  );

  const content = [...operators.cards, ...artifacts.cards, ...notes.cards];
  const direct = directOriginCards(content, options?.originLinks ?? []);
  if (direct.length) {
    for (const frame of frames.surfaces.values()) {
      const members = new Set(frame.memberIds);
      frame.memberIds = [
        ...frame.memberIds,
        ...direct
          .filter((card) => members.has(card.originSource.targetCardId))
          .map((card) => card.id),
      ];
    }
  }
  const surfaceById = Object.fromEntries<CellCardSurfaceData>([
    ...operators.surfaces,
    ...artifacts.surfaces,
    ...notes.surfaces,
    ...frames.surfaces,
  ]);
  const cards = withGraphFrames(
    [...content, ...direct, ...frames.cards],
    surfaceById,
  );

  return {
    graph: {
      cards,
      pipes: buildCellPipes(document, new Set(cards.map((card) => card.id)), {
        semantics,
        originLinks: options?.originLinks,
        pipeMetadataById: options?.pipeMetadataById,
      }),
    },
    surfaceById,
  };
}

export { annotationHexFromToken } from "./annotation-palette";
export { cellArtifactImageCells } from "./cell-artifact-adapter";
export { cellOriginFromWorld, snapPixelsToCell } from "./cell-adapter-shared";
export {
  canAssignToGraph,
  canvasMemberRefs,
  graphCommandsFromCellDeleteForDocument,
  graphCommandsFromCellMovesForDocument,
  graphCommandsFromCellResizeForDocument,
  graphCommandsFromMembership,
  graphCommandsFromOriginRole,
} from "./cell-canvas-commands";
export { frameCardId, graphIdOfFrameCard } from "./graph-frame-cards";
export {
  graphCommandsFromCellAddPlug,
  graphCommandsFromCellConfigChange,
  graphCommandsFromCellDelete,
  graphCommandsFromCellMoves,
  graphCommandsFromCellRemovePlug,
  graphCommandsFromCellResize,
} from "./cell-operator-adapter";
export {
  graphCommandsFromCellConnect,
  originRoleInGraph,
} from "./cell-pipe-adapter";

export type { CellCardImages, CellCardMetadata } from "./cell-artifact-adapter";
export type {
  CellNodeRunState,
  CellNodeSecretState,
} from "./cell-operator-adapter";
export type {
  CellOriginLink,
  CellPipeMetadata,
  OriginRoleInGraph,
} from "./cell-pipe-adapter";
export type { CellMembershipChange } from "./graph-membership";
