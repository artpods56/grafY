"use client";

import * as React from "react";
import useSWR from "swr";

import {
  libraryFoldersApi,
  renameLibraryArtifact,
  type CanvasGraph,
  type NodeRegistry,
  type PlacedLibraryItem,
  type CanvasOrigin,
} from "@/lib/api";

import {
  cardArtifactRefs,
  type ArtifactCardValue,
} from "../../../artifacts/artifact-card";
import type {
  ArtifactCardEdge,
  ArtifactCardNode,
} from "../../../artifacts/card-presentation";
import {
  libraryFileDisplayName,
  libraryTypeTitles,
} from "../../../artifacts/side-panel/library-tree";
import { isProjectGraphCallSpec } from "../../../authoring/project-graphs";
import type { WorkflowNode } from "../../../authoring/types";
import type { RoomInstanceState } from "../../../collaboration";
import type { FilesPanelContext } from "../panel-module";

import {
  projectFilesModel,
  type FileUse,
  type FilesCard,
  type FilesGraphInput,
  type FilesLibraryFacts,
  type FilesOrigin,
  type FilesStepState,
  type OutputCard,
  type ProjectFilesInput,
} from "./project-files-model";

/** Loose steps and cards sit in a section of their own on the Project canvas. */
export const LOOSE_FILES_GRAPH_ID = "";

export interface FilesPanelInput {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly projectName?: string | null;
  readonly openGraphId: string | null;
  /** Every Graph of the head document. */
  readonly graphs: readonly CanvasGraph[];
  /** The canvas as it holds it now (ahead of the head). */
  readonly openNodes: readonly WorkflowNode[];
  readonly openOrigins: readonly CanvasOrigin[];
  readonly openCards: readonly ArtifactCardNode[];
  readonly openLinks: readonly ArtifactCardEdge[];
  readonly onNameResult?: FilesPanelContext["onNameResult"];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly statesLoaded: boolean;
  readonly registry: NodeRegistry | null;
  readonly refreshToken: number;
  readonly canEdit: boolean;
  /** The canvas upload's words ("Uploading 3 of 14…"), or null. */
  readonly uploading: string | null;
  readonly offline: boolean;
  readonly placeItems: (items: readonly PlacedLibraryItem[]) => void;
  /** Select a card on the canvas and pan it into view. */
  readonly showCard: (cardId: string) => void;
  readonly showStep: (nodeId: string) => void;
  /** Focus a Graph frame on the Project canvas. Returns `false` if refused. */
  readonly openGraph: (graphId: string) => boolean | void;
  /**
   * Optional leave-guarded entry for jumping to a use. When supplied,
   * `pending` is not recorded until the caller invokes `revealCrossGraphUse`.
   */
  readonly requestCrossGraphUse?: (use: FileUse) => void;
  readonly addFiles: () => void;
  /** Pick a folder to add, where the browser can (`webkitdirectory`). */
  readonly addFolder: (() => void) | null;
  /** Use in a step… for these files; the card they came from, if any. */
  readonly useInStep: (
    items: readonly PlacedLibraryItem[],
    sourceCardId?: string | null,
  ) => void;
}

function refIds(value: ArtifactCardValue | null | undefined): string[] {
  return cardArtifactRefs(value).map((ref) => ref.artifact_id);
}

function refType(value: ArtifactCardValue | null | undefined): string {
  return value?.artifact_type ?? "";
}

function originsOf(origins: readonly CanvasOrigin[]): FilesOrigin[] {
  return origins.map((origin) => ({
    toNode: origin.to_node,
    sourceCardIds: origin.source_card_ids ?? null,
    artifactIds: refIds(origin.value),
    artifactType: refType(origin.value),
    isList: "item_refs" in origin.value,
  }));
}

function cardsOf(
  cards: readonly {
    readonly id: string;
    readonly value: ArtifactCardValue | null | undefined;
    readonly title: string | null | undefined;
  }[],
  links: readonly {
    readonly source: string;
    readonly target: string;
    readonly port: string | undefined;
  }[],
  outputsByNode: ReadonlyMap<
    string,
    | readonly { readonly name: string; readonly title?: string | null }[]
    | undefined
  >,
) {
  const sources: FilesCard[] = [];
  const outputCards: OutputCard[] = [];
  const byTarget = new Map(links.map((link) => [link.target, link]));
  for (const card of cards) {
    if (card.value) {
      sources.push({
        id: card.id,
        artifactIds: refIds(card.value),
        artifactType: refType(card.value),
        isList: "item_refs" in card.value,
      });
      continue;
    }
    const link = byTarget.get(card.id);
    if (!link?.port || !outputsByNode.has(link.source)) continue;
    const port = outputsByNode
      .get(link.source)
      ?.find((output) => output.name === link.port);
    outputCards.push({
      cardId: card.id,
      nodeId: link.source,
      portTitle: port?.title ?? link.port,
      title: card.title ?? null,
    });
  }
  return { cards: sources, outputCards };
}

function memberGraphId(graphId: string | null | undefined): string {
  return graphId ?? LOOSE_FILES_GRAPH_ID;
}

/** The canvas is one document: files come from the live nodes and cards. */
export type FilesPanelController = FilesPanelContext & {
  /** Records a reveal target and focuses its Graph frame. */
  readonly revealCrossGraphUse: (
    use: Pick<FileUse, "graphId" | "cardId" | "nodeId">,
  ) => void;
};

export function useFilesPanel(input: FilesPanelInput): FilesPanelController {
  const {
    workspaceId,
    openGraphId,
    graphs,
    openNodes,
    openOrigins,
    openCards,
    openLinks,
    instanceStates,
    statesLoaded,
    registry,
  } = input;

  // The same key the Library panel and the canvas read, so a rename lands
  // everywhere at once.
  const library = useSWR(["library-tree", workspaceId], () =>
    libraryFoldersApi.listTree(workspaceId),
  );

  const typeTitles = React.useMemo(
    () => libraryTypeTitles(registry?.artifact_types ?? []),
    [registry],
  );
  const items = React.useMemo(() => library.data?.items ?? [], [library.data]);
  const itemsById = React.useMemo(
    () => new Map(items.map((item) => [item.artifact.artifact_id, item])),
    [items],
  );
  const facts = React.useMemo(() => {
    const folders = new Map(
      (library.data?.folders ?? []).map((folder) => [
        folder.folder_id,
        folder.name,
      ]),
    );
    return new Map<string, FilesLibraryFacts>(
      items.map((item) => [
        item.artifact.artifact_id,
        {
          name: libraryFileDisplayName(item, typeTitles),
          folderName: item.folder_id
            ? (folders.get(item.folder_id) ?? null)
            : null,
          byteSize: item.artifact.byte_size ?? null,
        },
      ]),
    );
  }, [items, library.data?.folders, typeTitles]);

  const graphNames = React.useMemo(
    () => new Map(graphs.map((graph) => [graph.id, graph.name])),
    [graphs],
  );

  const openStates = React.useMemo(() => {
    if (!statesLoaded) return null;
    const out: Record<string, FilesStepState> = {};
    for (const [id, state] of Object.entries(instanceStates)) {
      out[id] = {
        state: state.state,
        lastResultFingerprint: state.last_result_fingerprint,
        errorCode: state.error_code ?? null,
        errorDetail: state.error_detail ?? null,
      };
    }
    return out;
  }, [instanceStates, statesLoaded]);

  const graphInputs = React.useMemo<FilesGraphInput[]>(() => {
    const groups = [
      ...graphs.map((graph) => ({ id: graph.id, name: graph.name })),
    ];
    const hasLoose =
      openNodes.some(
        (node) => memberGraphId(node.graphId) === LOOSE_FILES_GRAPH_ID,
      ) ||
      openCards.some(
        (card) => memberGraphId(card.graphId) === LOOSE_FILES_GRAPH_ID,
      );
    if (hasLoose) {
      groups.push({
        id: LOOSE_FILES_GRAPH_ID,
        name: input.projectName ?? "",
      });
    }
    return groups.map((group) => {
      const nodes = openNodes.filter(
        (node) => memberGraphId(node.graphId) === group.id,
      );
      const cards = openCards.filter(
        (card) => memberGraphId(card.graphId) === group.id,
      );
      const nodeIds = new Set(nodes.map((node) => node.id));
      const cardIds = new Set(cards.map((card) => card.id));
      const origins = openOrigins.filter((origin) =>
        nodeIds.has(origin.to_node),
      );
      const links = openLinks.filter(
        (edge) => nodeIds.has(edge.source) || cardIds.has(edge.target),
      );
      return {
        id: group.id,
        name: group.name,
        stepTitles: Object.fromEntries(
          nodes.map((node) => [
            node.id,
            isProjectGraphCallSpec(node.data.spec)
              ? (graphNames.get(node.data.spec.operator_id) ??
                node.data.spec.title)
              : node.data.spec.title,
          ]),
        ),
        origins: originsOf(origins),
        ...cardsOf(
          cards.map((card) => ({
            id: card.id,
            value: card.data.artifactRef,
            title: card.data.title,
          })),
          links.map((edge) => ({
            source: edge.source,
            target: edge.target,
            port: edge.data?.sourcePortName,
          })),
          new Map(nodes.map((node) => [node.id, node.data.spec.outputs])),
        ),
        states: openStates,
      };
    });
  }, [
    graphNames,
    graphs,
    input.projectName,
    openCards,
    openLinks,
    openNodes,
    openOrigins,
    openStates,
  ]);

  const modelInput = React.useMemo<ProjectFilesInput>(
    () => ({
      graphs: graphInputs,
      openGraphId,
      projectName: input.projectName ?? null,
      library: facts,
      fallbackName: (type) =>
        registry?.artifact_types.find((spec) => spec.key.id === type)?.title ??
        type,
    }),
    [facts, graphInputs, input.projectName, openGraphId, registry],
  );
  const model = React.useMemo(
    () => projectFilesModel(modelInput),
    [modelInput],
  );

  const { showCard, showStep, openGraph, requestCrossGraphUse } = input;

  const revealCrossGraphUse = React.useCallback(
    (use: Pick<FileUse, "graphId" | "cardId" | "nodeId">) => {
      if (use.graphId) {
        const accepted = openGraph(use.graphId);
        if (accepted === false) return;
      }
      if (use.cardId) showCard(use.cardId);
      else if (use.nodeId) showStep(use.nodeId);
    },
    [openGraph, showCard, showStep],
  );

  const showUse = (use: FileUse) => {
    if (requestCrossGraphUse) {
      requestCrossGraphUse(use);
      return;
    }
    revealCrossGraphUse(use);
  };

  return {
    model,
    modelInput,
    itemsById,
    loading: library.data === undefined && library.error === undefined,
    canEdit: input.canEdit,
    uploading: input.uploading,
    offline: input.offline,
    onShowUse: showUse,
    onNameResult: input.canEdit ? input.onNameResult : undefined,
    revealCrossGraphUse,
    onShowUses: (artifactId) => {
      const [first] = model.uses.get(artifactId) ?? [];
      if (first) showUse(first);
    },
    onPlace: (placed) => {
      if (!input.canEdit || placed.length === 0) return;
      input.placeItems(placed);
    },
    onRename: async (artifactId, name) => {
      await renameLibraryArtifact(workspaceId, artifactId, name);
      await library.mutate();
    },
    onAddFiles: input.addFiles,
    onAddFolder: input.addFolder,
    onUseInStep: (items, sourceCardId) => {
      if (!input.canEdit || items.length === 0) return;
      input.useInStep(
        items,
        sourceCardId && openCards.some((card) => card.id === sourceCardId)
          ? sourceCardId
          : null,
      );
    },
  };
}
