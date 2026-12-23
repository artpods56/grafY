"use client";

import * as React from "react";
import useSWR from "swr";

import {
  libraryFoldersApi,
  renameLibraryArtifact,
  type GraphDefinition,
  type NodeRegistry,
  type PlacedLibraryItem,
  type SavedGraphOrigin,
} from "@/lib/api";
import { listGraphInstances } from "@/lib/api/runs";
import { t } from "@/lib/i18n";

import {
  cardArtifactRefs,
  type ArtifactCardValue,
} from "../../../artifacts/artifact-card";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../../artifacts/artifact-viewer";
import {
  libraryFileDisplayName,
  libraryTypeTitles,
} from "../../../artifacts/side-panel/library-tree";
import { instancesByNode } from "../../../artifacts/use-graph-outputs";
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

export interface FilesPanelInput {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly projectName?: string | null;
  readonly openGraphId: string | null;
  /** Every Graph of the head document. */
  readonly graphs: readonly GraphDefinition[];
  /** The open Graph as the canvas holds it now (ahead of the head). */
  readonly openNodes: readonly WorkflowNode[];
  readonly openOrigins: readonly SavedGraphOrigin[];
  readonly openCards: readonly ArtifactViewerNode[];
  readonly openLinks: readonly ArtifactViewerEdge[];
  readonly onNameResult?: FilesPanelContext["onNameResult"];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly statesLoaded: boolean;
  readonly itemsOf: (
    nodeId: string,
  ) => { readonly done: number; readonly total: number } | null;
  readonly registry: NodeRegistry | null;
  readonly refreshToken: number;
  readonly canEdit: boolean;
  /** The canvas upload's words ("Uploading 3 of 14…"), or null. */
  readonly uploading: string | null;
  readonly offline: boolean;
  readonly placeItems: (items: readonly PlacedLibraryItem[]) => void;
  /** Select a card on the open Graph and pan it into view. */
  readonly showCard: (cardId: string) => void;
  readonly showStep: (nodeId: string) => void;
  /** Switch the canvas to another Graph of this Project (`?graph=`). Returns `false` if refused. */
  readonly openGraph: (graphId: string) => boolean | void;
  /**
   * Optional leave-guarded entry for jumping to a use on another Graph. When
   * supplied, `pending` is not recorded until the caller invokes
   * `revealCrossGraphUse` after the guard permits the switch.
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

type GraphStates = Readonly<
  Record<string, Readonly<Record<string, FilesStepState>>>
>;

type OtherInstancesKey = readonly [
  "project-files-instances",
  string,
  string,
  ...string[],
];

async function loadOtherStates([
  ,
  workspaceId,
  projectId,
  ...graphIds
]: OtherInstancesKey): Promise<GraphStates> {
  const lists = await Promise.all(
    graphIds.map((graphId) =>
      listGraphInstances(workspaceId, projectId, graphId),
    ),
  );
  const out: Record<string, Record<string, FilesStepState>> = {};
  graphIds.forEach((graphId, index) => {
    const list = lists[index];
    if (!list) return;
    const states: Record<string, FilesStepState> = {};
    for (const [nodeId, instance] of instancesByNode(list)) {
      states[nodeId] = {
        state: instance.state,
        lastResultFingerprint: instance.last_result_fingerprint,
        errorCode: instance.error_code ?? null,
        errorDetail: instance.error_detail ?? null,
      };
    }
    out[graphId] = states;
  });
  return out;
}

function refIds(value: ArtifactCardValue | null | undefined): string[] {
  return cardArtifactRefs(value).map((ref) => ref.artifact_id);
}

function refType(value: ArtifactCardValue | null | undefined): string {
  return value?.artifact_type ?? "";
}

function originsOf(origins: readonly SavedGraphOrigin[]): FilesOrigin[] {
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

/** The open canvas can be ahead of its saved definition. Other definitions
 * come from the project head, with one instance list per definition. */
export type FilesPanelController = FilesPanelContext & {
  /** Records a cross-graph reveal target and switches to its Graph. */
  readonly revealCrossGraphUse: (
    use: Pick<FileUse, "graphId" | "cardId" | "nodeId">,
  ) => void;
};

export function useFilesPanel(input: FilesPanelInput): FilesPanelController {
  const {
    workspaceId,
    projectId,
    openGraphId,
    graphs,
    openNodes,
    openOrigins,
    openCards,
    openLinks,
    instanceStates,
    statesLoaded,
    itemsOf,
    registry,
    refreshToken,
  } = input;

  // The same key the Library panel and the canvas read, so a rename lands
  // everywhere at once.
  const library = useSWR(["library-tree", workspaceId], () =>
    libraryFoldersApi.listTree(workspaceId),
  );

  const otherGraphIds = graphs
    .map((graph) => graph.id)
    .filter((id) => id !== openGraphId);
  const otherKey: OtherInstancesKey | null =
    projectId && otherGraphIds.length > 0
      ? ["project-files-instances", workspaceId, projectId, ...otherGraphIds]
      : null;
  // A new SWR key can start its own read in the same commit as room.ready.
  // Only a read started under this revision can satisfy the refresh.
  const lastReadToken = React.useRef(refreshToken);
  const others = useSWR<GraphStates, Error, OtherInstancesKey | null>(
    otherKey,
    (key) => {
      lastReadToken.current = refreshToken;
      return loadOtherStates(key);
    },
    { keepPreviousData: true },
  );
  const { mutate: mutateOthers } = others;
  React.useEffect(() => {
    if (lastReadToken.current === refreshToken) return;
    lastReadToken.current = refreshToken;
    void mutateOthers();
  }, [mutateOthers, refreshToken]);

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

  const operatorSpecs = React.useMemo(
    () =>
      new Map((registry?.nodes ?? []).map((spec) => [spec.operator_id, spec])),
    [registry],
  );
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
    const out: FilesGraphInput[] = [];
    for (const graph of graphs) {
      if (graph.id === openGraphId) continue;
      const document = graph.document;
      out.push({
        id: graph.id,
        name: graph.name,
        stepTitles: Object.fromEntries(
          document.nodes.map((node) => [
            node.id,
            node.kind === "call"
              ? (graphNames.get(node.operator_id) ?? t("runs.what.unknown"))
              : (operatorSpecs.get(node.operator_id)?.title ??
                t("runs.what.unknown")),
          ]),
        ),
        origins: originsOf(document.origins),
        ...cardsOf(
          (document.presentation?.viewers ?? []).map((viewer) => ({
            id: viewer.id,
            value: viewer.artifact_ref,
            title: viewer.title,
          })),
          (document.presentation?.links ?? []).map((link) => ({
            source: link.source_node_id,
            target: link.target_viewer_id,
            port: link.source_port_name,
          })),
          new Map(
            document.nodes.map((node) => [
              node.id,
              operatorSpecs.get(node.operator_id)?.outputs,
            ]),
          ),
        ),
        states: others.data?.[graph.id] ?? null,
      });
    }
    if (openGraphId !== null) {
      out.unshift({
        id: openGraphId,
        name: graphNames.get(openGraphId) ?? "",
        stepTitles: Object.fromEntries(
          openNodes.map((node) => [
            node.id,
            isProjectGraphCallSpec(node.data.spec)
              ? (graphNames.get(node.data.spec.operator_id) ??
                node.data.spec.title)
              : node.data.spec.title,
          ]),
        ),
        origins: originsOf(openOrigins),
        ...cardsOf(
          openCards.map((card) => ({
            id: card.id,
            value: card.data.artifactRef,
            title: card.data.title,
          })),
          openLinks.map((edge) => ({
            source: edge.source,
            target: edge.target,
            port: edge.data?.sourcePortName,
          })),
          new Map(openNodes.map((node) => [node.id, node.data.spec.outputs])),
        ),
        states: openStates,
        itemsOf,
      });
    }
    return out;
  }, [
    graphNames,
    graphs,
    itemsOf,
    openCards,
    openGraphId,
    openLinks,
    openNodes,
    openOrigins,
    openStates,
    operatorSpecs,
    others.data,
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

  // Show where it's used on another Graph: switch, then reveal once the
  // canvas holds that Graph's cards.
  const pending = React.useRef<
    | (Pick<FileUse, "graphId" | "cardId" | "nodeId"> & {
        readonly fromGraphId: string | null;
      })
    | null
  >(null);
  const { showCard, showStep, openGraph, requestCrossGraphUse } = input;
  React.useEffect(() => {
    pending.current = null;
  }, [input.projectId]);
  React.useEffect(() => {
    const use = pending.current;
    if (!use) return;
    if (openGraphId !== use.fromGraphId && openGraphId !== use.graphId) {
      pending.current = null;
      return;
    }
    if (use.graphId !== openGraphId) return;
    const targetGraph = graphs.find((graph) => graph.id === use.graphId);
    const targetExistsInHead = targetGraph
      ? use.cardId
        ? (targetGraph.document.presentation?.viewers?.some(
            (viewer) => viewer.id === use.cardId,
          ) ?? false)
        : targetGraph.document.nodes.some((node) => node.id === use.nodeId)
      : false;
    const ready = use.cardId
      ? openCards.some((card) => card.id === use.cardId)
      : openNodes.some((node) => node.id === use.nodeId);
    if (!ready) {
      if (targetGraph && !targetExistsInHead) pending.current = null;
      return;
    }
    pending.current = null;
    if (use.cardId) showCard(use.cardId);
    else if (use.nodeId) showStep(use.nodeId);
  }, [graphs, openCards, openGraphId, openNodes, showCard, showStep]);

  const revealCrossGraphUse = React.useCallback(
    (use: Pick<FileUse, "graphId" | "cardId" | "nodeId">) => {
      pending.current = null;
      const accepted = openGraph(use.graphId);
      if (accepted === false) return;
      pending.current = { ...use, fromGraphId: openGraphId };
    },
    [openGraph, openGraphId],
  );

  const showUse = (use: FileUse) => {
    if (use.graphId !== openGraphId) {
      if (requestCrossGraphUse) {
        requestCrossGraphUse(use);
        return;
      }
      revealCrossGraphUse(use);
      return;
    }
    if (use.cardId) showCard(use.cardId);
    else if (use.nodeId) showStep(use.nodeId);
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
