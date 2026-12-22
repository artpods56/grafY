"use client";

import * as React from "react";
import useSWR from "swr";

import {
  libraryFoldersApi,
  type NodeRegistry,
  type PlacedLibraryItem,
} from "@/lib/api";

import { artifactOriginConnections } from "../../artifacts/artifact-connections";
import {
  ARTIFACT_VIEWER_EDGE_TYPE,
  ARTIFACT_VIEWER_INPUT_HANDLE,
  type ArtifactViewerCanvasState,
  type ArtifactViewerEdge,
  type GraphPresentation,
} from "../../artifacts/artifact-viewer";
import { usePdfPageInfos } from "../../artifacts/use-pdf-page-infos";
import {
  connectionRouteForPortSelection,
  connectionRouteMatchesSelection,
  connectionRoutesForPorts,
  deduplicateMarkdownTextRoutes,
} from "../../authoring/connection-routes";
import { workflowEdgeRouteOption } from "../../authoring/graph-authoring";
import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import type { ResolvedGraphSemantics } from "../../authoring/graph-semantics";
import {
  portMetaForPort,
  resolvedPortArtifactType,
  type WorkflowEdge,
  type WorkflowEdgeRouteOption,
  type WorkflowNodeConfig,
} from "../../authoring/types";
import type { useWorkbenchSyncReducer } from "../../collaboration/useWorkbenchSyncReducer";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { useNodeSecrets } from "../../execution/useNodeSecrets";
import type { useWorkbenchRunReducer } from "../../execution/useWorkbenchRunReducer";
import {
  activeRunForNode,
  buildWorkbenchCellScene,
  singlePdfCardArtifactIds,
} from "../workbench-cell-canvas";
import {
  stabilizeCellScene,
  type WorkbenchCellScene,
} from "./stabilize-cell-scene";

type ArtifactTypes = NodeRegistry["artifact_types"];
type ArtifactConversions = NodeRegistry["artifact_conversions"];
type NodeSecrets = ReturnType<typeof useNodeSecrets>;
type RunState = ReturnType<typeof useWorkbenchRunReducer>;
type SyncState = ReturnType<typeof useWorkbenchSyncReducer>;

/**
 * Workflow edges as the canvas draws them: each with the routes its two ports
 * allow (the active one kept even when the catalog no longer offers it), the
 * titles of its conversions, and the collection modes it may switch to.
 */
export function workflowCanvasEdges(
  edges: readonly WorkflowEdge[],
  graphSemantics: ResolvedGraphSemantics | null,
  artifactTypes: ArtifactTypes | undefined,
  artifactConversions: ArtifactConversions | undefined,
): WorkflowEdge[] {
  return edges.map((edge) => {
    const resolvedEdge = graphSemantics?.edges.get(edge.id);
    const sourceNode = graphSemantics?.nodes.get(edge.source);
    const targetNode = graphSemantics?.nodes.get(edge.target);
    const sourceMeta =
      resolvedEdge?.sourcePort && sourceNode
        ? portMetaForPort(
            resolvedEdge.sourcePort,
            resolvedEdge.sourceShape,
            undefined,
            sourceNode.artifactTypeBindings,
          )
        : null;
    const targetMeta =
      resolvedEdge?.targetPort && targetNode
        ? portMetaForPort(
            resolvedEdge.targetPort,
            resolvedEdge.targetPort.shape,
            edge.targetPlug ?? undefined,
            targetNode.artifactTypeBindings,
          )
        : null;
    const activeSelection = {
      projection: edge.data?.projection,
      conversionPath: edge.data?.conversionPath ?? [],
    };
    const routes =
      sourceMeta && targetMeta
        ? connectionRoutesForPorts(
            sourceMeta,
            targetMeta,
            artifactTypes ?? [],
            artifactConversions ?? [],
          )
        : [];
    const activeRoute =
      sourceMeta && targetMeta
        ? connectionRouteForPortSelection(
            sourceMeta,
            targetMeta,
            artifactTypes ?? [],
            artifactConversions ?? [],
            activeSelection,
          )
        : null;
    if (
      activeRoute &&
      !routes.some((route) =>
        connectionRouteMatchesSelection(route, activeSelection),
      )
    ) {
      routes.push(activeRoute);
    }
    const routeOptions = deduplicateMarkdownTextRoutes(
      routes,
      activeSelection,
    ).map(workflowEdgeRouteOption);
    const conversionTitles = activeSelection.conversionPath.map(
      (requestedConversion) =>
        artifactConversions?.find(
          (conversion) =>
            conversion.key.id === requestedConversion.id &&
            conversion.key.version === requestedConversion.version,
        )?.title ?? `${requestedConversion.id}@${requestedConversion.version}`,
    );
    const validModes = [...(resolvedEdge?.allowedCollectionModes ?? [])];
    return {
      ...edge,
      data: {
        ...edge.data,
        enabled: edge.data?.enabled ?? true,
        collectionMode: edge.data?.collectionMode ?? "direct",
        conversionTitles,
        routeOptions,
        allowedCollectionModes: edge.data?.compatibilityIssues?.length
          ? []
          : validModes,
      },
    };
  });
}

function sameProjectionPath(
  route: WorkflowEdgeRouteOption,
  path: readonly string[] | undefined,
): boolean {
  return (
    (route.projection?.path.length === path?.length &&
      route.projection?.path.every(
        (segment, index) => segment === path?.[index],
      )) === true
  );
}

/**
 * Output-card feeds as the canvas draws them: the whole output, or one of the
 * fields its type projects (sorted by title), with the active field's title.
 */
export function artifactViewerCanvasEdges(
  viewerEdges: readonly ArtifactViewerEdge[],
  nodes: readonly WorkflowNode[],
  artifactTypes: ArtifactTypes | undefined,
): ArtifactViewerEdge[] {
  return viewerEdges.map((edge) => {
    const sourceNode = nodes.find((node) => node.id === edge.source);
    const sourcePort = sourceNode?.data.spec.outputs.find(
      (port) => port.name === edge.data?.sourcePortName,
    );
    const sourceArtifactTypeKey =
      sourceNode && sourcePort
        ? resolvedPortArtifactType(
            sourcePort,
            sourceNode.data.artifactTypeBindings,
          )
        : null;
    const sourceArtifactType = sourceArtifactTypeKey
      ? artifactTypes?.find(
          (candidate) =>
            candidate.key.id === sourceArtifactTypeKey.id &&
            candidate.key.schema_version ===
              sourceArtifactTypeKey.schema_version,
        )
      : undefined;
    const projections = [...(sourceArtifactType?.field_projections ?? [])].sort(
      (left, right) => left.title.localeCompare(right.title),
    );
    const routeOptions: WorkflowEdgeRouteOption[] = [
      { conversionPath: [], conversionTitles: [] },
      ...projections.map((projection) => ({
        projection: { path: [...projection.path] },
        projectionTitle: projection.title,
        conversionPath: [],
        conversionTitles: [],
      })),
    ];
    const activePath = edge.data?.projection?.path;
    if (
      activePath?.length &&
      !routeOptions.some((route) => sameProjectionPath(route, activePath))
    ) {
      routeOptions.push({
        projection: { path: [...activePath] },
        conversionPath: [],
        conversionTitles: [],
      });
    }
    const activeProjectionTitle = routeOptions.find((route) =>
      sameProjectionPath(route, activePath),
    )?.projectionTitle;
    return {
      ...edge,
      type: ARTIFACT_VIEWER_EDGE_TYPE,
      targetHandle: ARTIFACT_VIEWER_INPUT_HANDLE,
      data: {
        ...edge.data,
        sourcePortName: edge.data?.sourcePortName ?? "",
        projectionTitle: activeProjectionTitle,
        routeOptions,
      },
    };
  });
}

export interface CanvasSceneInput {
  workspaceId: string;
  projectId: string | null;
  openGraphId: string | null;
  refreshToken?: number;
  registry: NodeRegistry | undefined;
  authoredDocument: AuthoredGraphDocument;
  graphSemantics: ResolvedGraphSemantics | null;
  sharedPresentation: GraphPresentation;
  /** The artifact-card layer of the open Graph. */
  artifactViewers: ArtifactViewerCanvasState;
  nodes: readonly WorkflowNode[];
  edges: readonly WorkflowEdge[];
  selectedEdgeIdSet: ReadonlySet<string>;
  collapsedAppendices: ReadonlySet<string>;
  configSections: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
  nodeSecretStatuses: NodeSecrets["nodeSecretStatuses"];
  credentials: NodeSecrets["credentials"];
  refreshCredentials: NodeSecrets["refreshCredentials"];
  selectCredential: NodeSecrets["selectCredential"];
  verifyCredential: NodeSecrets["verifyCredential"];
  canManageSecrets: boolean;
  canEditProject: boolean;
  canStartRun: boolean;
  canCancelRun: boolean;
  credentialsSettingsHref: string;
  packsSettingsHref: string | undefined;
  activeGraph: SyncState["activeGraph"];
  callTrail: SyncState["callTrail"];
  nodeProgress: SyncState["projectRoom"]["nodeProgress"];
  canRunSavedGraph: boolean;
  running?: boolean;
  runBlockedReason: string | null;
  resultByNodeId?: RunState["resultByNodeId"];
  updatingNodeId?: string | null;
  nodeInstanceStates: RunState["nodeInstanceStates"];
  openGraphRuns: RunState["openGraphRuns"];
  cancellingRunIds: RunState["cancellingRunIds"];
  cancelGraphRun: RunState["cancelGraphRun"];
  localAuthoringEnabled: boolean;
  updateConfigPatch: (nodeId: string, patch: WorkflowNodeConfig) => void;
}

// Only a committed render may replace the comparison baseline. An abandoned
// render can read it without evicting the props the canvas is still showing.
function createSceneCache() {
  let committed: WorkbenchCellScene | null = null;
  return {
    stabilize: (next: WorkbenchCellScene) =>
      stabilizeCellScene(committed, next),
    commit(scene: WorkbenchCellScene | null) {
      committed = scene;
    },
  };
}

/**
 * Everything the cell canvas draws, built from the open Graph: the pipes of
 * all three kinds, the Library names, PDF page counts and picture sizes its
 * cards show, and the scene `buildWorkbenchCellScene` makes of them.
 */
export function useCanvasScene({
  workspaceId,
  projectId,
  openGraphId,
  refreshToken = 0,
  registry,
  authoredDocument,
  graphSemantics,
  sharedPresentation,
  artifactViewers: activeArtifactViewers,
  nodes,
  edges,
  selectedEdgeIdSet,
  collapsedAppendices,
  configSections,
  nodeSecretStatuses,
  credentials,
  refreshCredentials,
  selectCredential,
  verifyCredential,
  canManageSecrets,
  canEditProject,
  canStartRun,
  canCancelRun,
  credentialsSettingsHref,
  packsSettingsHref,
  activeGraph,
  callTrail,
  nodeProgress,
  canRunSavedGraph,
  runBlockedReason,
  nodeInstanceStates,
  resultByNodeId,
  updatingNodeId,
  openGraphRuns,
  cancellingRunIds,
  cancelGraphRun,
  localAuthoringEnabled,
  updateConfigPatch,
}: CanvasSceneInput) {
  const baseArtifactOriginEdges = React.useMemo(
    () =>
      artifactOriginConnections(
        activeArtifactViewers.nodes,
        activeArtifactViewers.edges,
        nodes,
        authoredDocument.origins,
        graphSemantics,
      ),
    [
      activeArtifactViewers.nodes,
      activeArtifactViewers.edges,
      nodes,
      authoredDocument.origins,
      graphSemantics,
    ],
  );
  const artifactOriginCanvasEdges = React.useMemo(
    () =>
      baseArtifactOriginEdges.map((edge) => ({
        ...edge,
        selected: selectedEdgeIdSet.has(edge.id),
      })),
    [baseArtifactOriginEdges, selectedEdgeIdSet],
  );

  const canvasEdges = React.useMemo<WorkflowEdge[]>(
    () =>
      workflowCanvasEdges(
        edges,
        graphSemantics,
        registry?.artifact_types,
        registry?.artifact_conversions,
      ),
    [
      edges,
      graphSemantics,
      registry?.artifact_conversions,
      registry?.artifact_types,
    ],
  );

  const viewerCanvasEdges = React.useMemo<ArtifactViewerEdge[]>(
    () =>
      artifactViewerCanvasEdges(
        activeArtifactViewers.edges,
        nodes,
        registry?.artifact_types,
      ),
    [activeArtifactViewers.edges, nodes, registry?.artifact_types],
  );

  // The Library panel's cached tree names the files artifact cards show.
  const { data: libraryTree } = useSWR(["library-tree", workspaceId], () =>
    libraryFoldersApi.listTree(workspaceId),
  );
  const libraryItemsByArtifactId = React.useMemo(() => {
    const items = new Map<string, PlacedLibraryItem>();
    for (const item of libraryTree?.items ?? []) {
      items.set(item.artifact.artifact_id, item);
    }
    return items;
  }, [libraryTree]);

  const pdfCardArtifactIds = React.useMemo(
    () =>
      registry
        ? singlePdfCardArtifactIds(
            activeArtifactViewers.nodes,
            viewerCanvasEdges,
            nodes,
            registry,
          )
        : [],
    [activeArtifactViewers.nodes, viewerCanvasEdges, nodes, registry],
  );
  const { pageInfos: pdfPageInfos, retry: retryPdfInfo } = usePdfPageInfos(
    workspaceId,
    pdfCardArtifactIds,
  );

  const [cellImageNaturalSizes, setCellImageNaturalSizes] = React.useState<
    ReadonlyMap<string, { width: number; height: number }>
  >(() => new Map());
  const onCellArtifactImageLoad = React.useCallback(
    (imageUrl: string, size: { width: number; height: number }) => {
      setCellImageNaturalSizes((current) => {
        const existing = current.get(imageUrl);
        // Sharpening changes pixel dimensions, but only the aspect ratio
        // affects layout. Allow for rounding at the smallest thumbnail size.
        const existingRatio =
          existing && existing.width > 0 && existing.height > 0
            ? existing.width / existing.height
            : 0;
        const nextRatio =
          size.width > 0 && size.height > 0 ? size.width / size.height : 0;
        if (
          existingRatio > 0 &&
          nextRatio > 0 &&
          Math.abs(existingRatio - nextRatio) /
            Math.max(existingRatio, nextRatio) <=
            0.025
        ) {
          return current;
        }
        const next = new Map(current);
        next.set(imageUrl, size);
        return next;
      });
    },
    [],
  );

  const callPath = React.useMemo(
    () => callTrail.map((entry) => entry.nodeId),
    [callTrail],
  );
  const cancelForNode = React.useCallback(
    (nodeId: string) => {
      if (!canCancelRun) return;
      const active = activeRunForNode(openGraphRuns, nodeId, callPath);
      if (!active?.cancellable || cancellingRunIds.has(active.run_id)) return;
      return () => cancelGraphRun(active.run_id);
    },
    [callPath, canCancelRun, cancelGraphRun, cancellingRunIds, openGraphRuns],
  );

  const onCancelNodeRun = React.useCallback(
    (nodeId: string) => cancelForNode(nodeId)?.(),
    [cancelForNode],
  );

  const tableColumnScope = React.useMemo(
    () => ({ workspaceId, projectId, graphId: openGraphId, refreshToken }),
    [workspaceId, projectId, openGraphId, refreshToken],
  );
  const secretsVault = React.useMemo(
    () => ({
      workspaceId,
      canManageShared: canManageSecrets,
      canEditShared: canEditProject,
      canVerify: canStartRun,
      settingsHref: credentialsSettingsHref,
      credentials,
      refreshCredentials,
      selectCredential,
      verifyCredential,
    }),
    [
      workspaceId,
      canManageSecrets,
      canEditProject,
      canStartRun,
      credentialsSettingsHref,
      credentials,
      refreshCredentials,
      selectCredential,
      verifyCredential,
    ],
  );

  const [sceneCache] = React.useState(createSceneCache);
  const cellScene = React.useMemo(() => {
    if (!registry) return null;
    const built = buildWorkbenchCellScene({
      workspaceId,
      document: authoredDocument,
      registry,
      semantics: graphSemantics,
      presentation: sharedPresentation,
      nodes,
      nodeInstanceStates,
      resultByNodeId,
      updatingNodeId,
      collapsedAppendices,
      configSections,
      secrets: {
        statuses: nodeSecretStatuses,
        vault: secretsVault,
        savedNodes: activeGraph?.nodes ?? null,
        scope: `${openGraphId ?? "unsaved"}:${activeGraph?.roomEpoch ?? "none"}`,
      },
      canRun: canRunSavedGraph,
      runDisabledReason: runBlockedReason ?? undefined,
      canvasEdges,
      artifactViewerEdges: viewerCanvasEdges,
      artifactViewerNodes: activeArtifactViewers.nodes,
      artifactOriginEdges: baseArtifactOriginEdges,
      libraryItemsByArtifactId,
      imageNaturalSizes: cellImageNaturalSizes,
      pdfPageInfos,
      onRetryPdfInfo: retryPdfInfo,
      engineSettingsHref: packsSettingsHref,
      onOperatorConfigChange: localAuthoringEnabled
        ? updateConfigPatch
        : undefined,
      tableColumnScope,
      liveRun:
        projectId && openGraphId
          ? {
              projectId,
              graphId: openGraphId,
              callPath,
              progress: nodeProgress,
              runs: openGraphRuns,
              cancellingRunIds,
              canCancelRun,
              onCancelNodeRun,
            }
          : undefined,
    });
    return sceneCache.stabilize(built);
  }, [
    activeArtifactViewers.nodes,
    activeGraph,
    baseArtifactOriginEdges,
    viewerCanvasEdges,
    authoredDocument,
    callPath,
    canCancelRun,
    cancellingRunIds,
    sceneCache,
    secretsVault,
    tableColumnScope,
    canvasEdges,
    cellImageNaturalSizes,
    collapsedAppendices,
    configSections,
    graphSemantics,
    libraryItemsByArtifactId,
    localAuthoringEnabled,
    packsSettingsHref,
    nodeInstanceStates,
    resultByNodeId,
    updatingNodeId,
    nodeSecretStatuses,
    nodes,
    onCancelNodeRun,
    openGraphId,
    openGraphRuns,
    pdfPageInfos,
    projectId,
    canRunSavedGraph,
    runBlockedReason,
    nodeProgress,
    registry,
    retryPdfInfo,
    sharedPresentation,
    updateConfigPatch,
    workspaceId,
  ]);

  React.useLayoutEffect(() => {
    sceneCache.commit(cellScene);
  }, [sceneCache, cellScene]);

  return {
    artifactOriginCanvasEdges,
    canvasEdges,
    artifactViewerCanvasEdges: viewerCanvasEdges,
    cellImageNaturalSizes,
    onCellArtifactImageLoad,
    cellScene,
    cancelForNode,
    /** The Library's cached items, which a wire dropped off an input offers. */
    libraryItemsByArtifactId,
  };
}

export type CanvasScene = ReturnType<typeof useCanvasScene>;
