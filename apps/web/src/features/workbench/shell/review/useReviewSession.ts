"use client";

import * as React from "react";
import useSWR, { preload, useSWRConfig } from "swr";

import {
  getInstanceResult,
  type ArtifactOutputValue,
  type ArtifactRef,
  type ArtifactTypeSpec,
  type NodeRegistry,
  type SavedGraphOrigin,
} from "@/lib/api";
import { imagePath, imageThumbnailUrl } from "@/lib/api/images";
import { pdfPageUrl, pdfPath } from "@/lib/api/pdf";
import { formatRelative, t } from "@/lib/i18n";

import {
  CARD_TEXT_VALUE_BYTES,
  cardTextKey,
  fetchCardText,
} from "../../artifacts/artifact-renderers/card-text";
import { useInstanceOutputs } from "../../artifacts/use-graph-outputs";
import {
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
} from "../../authoring/project-graphs";
import {
  isServiceProviderNode,
  resolvedPortArtifactType,
  type WorkflowEdge,
  type WorkflowNode,
} from "../../authoring/types";
import type { RoomInstanceState } from "../../collaboration";
import { topologicalOrder } from "../panels/steps/steps-model";
import {
  failedSources,
  mappedInputList,
  reviewPairing,
  type ArtifactKind,
  type PairingEdge,
  type PairingNode,
  type PairingOrigin,
  type ReviewPairing,
} from "./review-pairing";
import {
  initialReviewState,
  reviewReducer,
  type ReviewAction,
  type ReviewEffect,
  type ReviewFilter,
  type ReviewState,
} from "./review-reducer";
import type { ReviewBanner, ReviewEntry, ReviewView } from "./review-view";
import {
  previewKindOfType,
  reviewableOutputs,
  type ReviewableOutput,
  type ReviewableStep,
} from "./reviewable";
import type { ReviewTarget } from "./use-review-route";

/** The open Graph's steps with their artifact outputs, in Steps order. */
export function reviewableSteps(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
): ReviewableStep[] {
  const steps = nodes.filter((node) => {
    const spec = node.data.spec;
    return (
      !isServiceProviderNode(spec) &&
      spec.operator_id !== GRAPH_INPUT_OPERATOR_ID &&
      spec.operator_id !== GRAPH_OUTPUT_OPERATOR_ID
    );
  });
  const ordered = topologicalOrder(
    steps.map((node) => ({
      id: node.id,
      title: node.data.spec.title,
      operatorId: node.data.spec.operator_id,
      kind: "step" as const,
      position: node.position,
    })),
    edges.map((edge) => ({
      source: edge.source,
      target: edge.target,
      enabled: edge.data?.enabled !== false,
    })),
  );
  const byId = new Map(steps.map((node) => [node.id, node]));
  return ordered.flatMap((row) => {
    const node = byId.get(row.id);
    if (!node) return [];
    return [
      {
        id: node.id,
        title: node.data.spec.title,
        outputs: node.data.spec.outputs
          .filter((port) => port.kind !== "service")
          .map((port) => ({
            name: port.name,
            title: port.title ?? port.name,
            type: resolvedPortArtifactType(
              port,
              node.data.artifactTypeBindings,
            ),
          })),
      },
    ];
  });
}

/** The Graph's reviewable outputs (§8.1), for the picker, the switch and the clicks. */
export function graphReviewableOutputs(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  artifactTypes: readonly ArtifactTypeSpec[],
): ReviewableOutput[] {
  return reviewableOutputs(reviewableSteps(nodes, edges), artifactTypes);
}

/** Every step upstream of `nodeId` along enabled edges. */
function ancestorsOf(nodeId: string, edges: readonly WorkflowEdge[]): string[] {
  const seen = new Set<string>();
  const queue = [nodeId];
  while (queue.length > 0) {
    const current = queue.shift();
    for (const edge of edges) {
      if (edge.target !== current || edge.data?.enabled === false) continue;
      if (seen.has(edge.source) || edge.source === nodeId) continue;
      seen.add(edge.source);
      queue.push(edge.source);
    }
  }
  return [...seen].sort();
}

type UpstreamKey = readonly ["review-upstream", string, string, string, string];

async function loadUpstream([
  ,
  workspaceId,
  projectId,
  graphId,
  joined,
]: UpstreamKey): Promise<Record<string, Record<string, ArtifactOutputValue>>> {
  const ids = joined
    .split(",")
    .map((part) => part.split("@")[0] ?? "")
    .filter(Boolean);
  const results = await Promise.all(
    ids.map((nodeId) =>
      getInstanceResult(workspaceId, projectId, {
        graph_id: graphId,
        node_id: nodeId,
        call_path: [],
      })
        .then((result) => [nodeId, result.outputs ?? {}] as const)
        .catch(() => [nodeId, {}] as const),
    ),
  );
  return Object.fromEntries(results);
}

export interface ReviewSessionInput {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly target: ReviewTarget | null;
  readonly setIndex: (index: number) => void;
  readonly close: () => void;
  readonly openOutput: (output: ReviewableOutput) => void;
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly SavedGraphOrigin[];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly statesLoaded: boolean;
  readonly registry: NodeRegistry | null;
  readonly refreshToken: number;
  /** The filter Review opens on (Steps' Review failed pages opens on Failed). */
  readonly initialFilter?: ReviewFilter;
  /** Runs one step; absent when this person can't run now. */
  readonly runStep?: (nodeId: string) => void;
  /** Runs every out-of-date step (the empty state's Run). */
  readonly runAll?: () => void;
  readonly showStep: (nodeId: string) => void;
}

function thumbnailUrl(
  workspaceId: string,
  ref: ArtifactRef,
  kind: string | null,
): string | null {
  if (kind === "image" || kind === "tiff") {
    return imageThumbnailUrl(imagePath(workspaceId, ref.artifact_id), 0);
  }
  if (kind === "pdf") {
    return pdfPageUrl(pdfPath(workspaceId, ref.artifact_id), 0);
  }
  return null;
}

/**
 * The adapter between the Workbench and Review (§8.2): reads the stored
 * output and what lies upstream of it, pairs them (`review-pairing.ts`), runs
 * the reducer's effects (page in the URL, prefetch i ± 2, reload, close) and
 * hands ReviewMode one `ReviewView`.
 */
export function useReviewSession(input: ReviewSessionInput): ReviewView {
  const {
    workspaceId,
    projectId,
    graphId,
    target,
    nodes,
    edges,
    origins,
    instanceStates,
    statesLoaded,
    registry,
    refreshToken,
  } = input;
  const artifactTypes = React.useMemo(
    () => registry?.artifact_types ?? [],
    [registry],
  );
  const previewKindOf = React.useCallback(
    (kind: ArtifactKind) =>
      previewKindOfType(
        { id: kind.artifact_type, schema_version: kind.schema_version },
        artifactTypes,
      ),
    [artifactTypes],
  );

  const nodeId = target?.nodeId ?? "";
  const port = target?.port ?? "";
  const node = nodes.find((candidate) => candidate.id === nodeId) ?? null;
  const instance = node ? instanceStates[node.id] : undefined;
  const fingerprint = instance?.last_result_fingerprint ?? null;

  const stored = useInstanceOutputs({
    workspaceId,
    projectId,
    graphId,
    nodeId,
    resultFingerprint: node ? fingerprint : null,
    refreshToken,
  });
  const output =
    stored.outputs.find((candidate) => candidate.port === port)?.value ?? null;

  const ancestors = React.useMemo(
    () => (node ? ancestorsOf(node.id, edges) : []),
    [edges, node],
  );
  // Keyed by each upstream step's stored output, so a new reading re-reads.
  const upstreamJoined = ancestors
    .map(
      (id) => `${id}@${instanceStates[id]?.last_result_fingerprint ?? "none"}`,
    )
    .join(",");
  const upstreamKey: UpstreamKey | null =
    projectId && graphId && ancestors.length > 0
      ? ["review-upstream", workspaceId, projectId, graphId, upstreamJoined]
      : null;
  const upstream = useSWR(upstreamKey, loadUpstream, {
    keepPreviousData: true,
  });

  const pairingEdges = React.useMemo<PairingEdge[]>(
    () =>
      edges.map((edge) => ({
        source: edge.source,
        sourcePort: edge.sourcePort,
        target: edge.target,
        targetPort: edge.targetPort,
        collectionMode: edge.data?.collectionMode ?? "direct",
        enabled: edge.data?.enabled !== false,
      })),
    [edges],
  );
  const pairingOrigins = React.useMemo<PairingOrigin[]>(
    () =>
      origins.map((origin) => ({
        id: origin.id,
        toNode: origin.to_node,
        toPort: origin.to_port,
        collectionMode: origin.collection_mode,
        value: origin.value,
      })),
    [origins],
  );
  const pairingNodes = React.useMemo<PairingNode[]>(
    () =>
      nodes.map((candidate) => ({
        id: candidate.id,
        title: candidate.data.spec.title,
        outputTitles: Object.fromEntries(
          candidate.data.spec.outputs.map((p) => [p.name, p.title ?? p.name]),
        ),
        inputTitles: Object.fromEntries(
          candidate.data.spec.inputs.map((p) => [p.name, p.title ?? p.name]),
        ),
      })),
    [nodes],
  );
  const upstreamData = upstream.data;
  const storedOutput = React.useCallback(
    (id: string, outputPort: string) =>
      upstreamData?.[id]?.[outputPort] ?? null,
    [upstreamData],
  );

  const pairing: ReviewPairing | null = React.useMemo(
    () =>
      output && node
        ? reviewPairing({
            nodeId: node.id,
            port,
            output,
            nodes: pairingNodes,
            edges: pairingEdges,
            origins: pairingOrigins,
            storedOutput,
            previewKindOf,
          })
        : null,
    [
      node,
      output,
      pairingEdges,
      pairingNodes,
      pairingOrigins,
      port,
      previewKindOf,
      storedOutput,
    ],
  );

  const itemsFailed =
    instance?.state === "failed" && instance.error_code === "items_failed";
  const failed = React.useMemo(
    () =>
      itemsFailed && node
        ? failedSources(
            instance?.error_detail ?? null,
            mappedInputList(node.id, {
              edges: pairingEdges,
              origins: pairingOrigins,
              storedOutput,
            }),
          )
        : [],
    [instance, itemsFailed, node, pairingEdges, pairingOrigins, storedOutput],
  );

  // --- The reducer, its effects run here (A4) ---------------------------
  const outputKey = target ? `${target.nodeId}:${target.port}` : "";
  const [state, setState] = React.useState<ReviewState>(() =>
    initialReviewState({
      index: target?.index ?? 0,
      filter: input.initialFilter,
    }),
  );
  const stateRef = React.useRef(state);
  const live = React.useRef(input);
  React.useLayoutEffect(() => {
    live.current = input;
  });
  const pairingRef = React.useRef(pairing);
  React.useLayoutEffect(() => {
    pairingRef.current = pairing;
  });
  const { mutate: mutateCache } = useSWRConfig();

  const runEffect = React.useCallback(
    (effect: ReviewEffect) => {
      switch (effect.kind) {
        case "setItem":
          live.current.setIndex(effect.index);
          return;
        case "prefetch": {
          const current = pairingRef.current;
          if (!current) return;
          for (const at of effect.indexes) {
            const ref = current.items[at];
            if (!ref) continue;
            const kind = previewKindOf(ref);
            if (kind === "image" || kind === "pdf" || kind === "table") {
              continue;
            }
            void preload(
              cardTextKey(workspaceId, ref.artifact_id, CARD_TEXT_VALUE_BYTES),
              fetchCardText,
            );
          }
          return;
        }
        case "reload":
          void upstream.mutate();
          if (projectId && graphId && nodeId) {
            void mutateCache([
              "instance-result",
              workspaceId,
              projectId,
              graphId,
              nodeId,
              [],
            ]);
          }
          return;
        case "close":
          live.current.close();
          return;
      }
    },
    [
      graphId,
      mutateCache,
      nodeId,
      previewKindOf,
      projectId,
      upstream,
      workspaceId,
    ],
  );

  const dispatch = React.useCallback(
    (action: ReviewAction) => {
      const effects: ReviewEffect[] = [];
      const next = reviewReducer(stateRef.current, action, (effect) =>
        effects.push(effect),
      );
      stateRef.current = next;
      setState(next);
      for (const effect of effects) runEffect(effect);
    },
    [runEffect],
  );

  // Another output starts over at its own item.
  const shownKey = React.useRef(outputKey);
  React.useEffect(() => {
    if (shownKey.current === outputKey) return;
    shownKey.current = outputKey;
    const next = initialReviewState({
      index: target?.index ?? 0,
      filter: live.current.initialFilter,
    });
    stateRef.current = next;
    setState(next);
  }, [outputKey, target?.index]);

  // The URL's item is the page on screen.
  const routeIndex = target?.index ?? 0;
  React.useEffect(() => {
    dispatch({ type: "itemFromRoute", index: routeIndex });
  }, [dispatch, routeIndex]);

  const ready =
    statesLoaded &&
    (fingerprint === null || !stored.loading || output !== null);
  const count = pairing?.items.length ?? 0;
  const errorMessage = stored.error ? stored.error.message : null;
  React.useEffect(() => {
    if (!target) return;
    if (errorMessage !== null && output === null) {
      dispatch({ type: "loadFailed", message: null });
      return;
    }
    if (!ready) return;
    dispatch({ type: "loaded", count, failedCount: failed.length });
  }, [
    count,
    dispatch,
    errorMessage,
    failed.length,
    output,
    ready,
    target,
    outputKey,
  ]);

  // --- Source ▾ ------------------------------------------------------------
  const [pickedLevel, setPickedLevel] = React.useState<{
    key: string;
    level: string;
  } | null>(null);
  const sourceLevel =
    pickedLevel?.key === outputKey &&
    pairing?.levels.some((level) => level.key === pickedLevel.level)
      ? pickedLevel.level
      : (pairing?.defaultLevel ?? null);

  const entryAt = React.useCallback(
    (index: number): ReviewEntry => {
      if (state.filter === "failed") {
        const failure = failed[index] ?? null;
        return {
          output: null,
          source: failure?.ref ?? null,
          sourceAligned: true,
          failure,
        };
      }
      const level = pairing?.levels.find((c) => c.key === sourceLevel);
      return {
        output: pairing?.items[index] ?? null,
        source: level?.refs[index] ?? null,
        sourceAligned: level?.aligned ?? false,
        failure: null,
      };
    },
    [failed, pairing, sourceLevel, state.filter],
  );

  const thumbLevel =
    pairing?.levels.find((level) => level.aligned && level.visual) ?? null;
  const thumbnailOf = React.useCallback(
    (index: number): string | null => {
      const ref =
        state.filter === "failed"
          ? (failed[index]?.ref ?? null)
          : (thumbLevel?.refs[index] ?? pairing?.items[index] ?? null);
      return ref ? thumbnailUrl(workspaceId, ref, previewKindOf(ref)) : null;
    },
    [failed, pairing, previewKindOf, state.filter, thumbLevel, workspaceId],
  );

  // --- Words ----------------------------------------------------------------
  const stepTitle = node?.data.spec.title ?? "";
  const outputTitle =
    node?.data.spec.outputs.find((candidate) => candidate.name === port)
      ?.title ?? port;
  const failedCount =
    typeof instance?.error_detail?.count === "number"
      ? instance.error_detail.count
      : failed.length;
  const runStep = input.runStep;

  let banner: ReviewBanner | null = null;
  if (itemsFailed) {
    banner = {
      kind: "failed",
      text: output
        ? t("review.failedPages", {
            count: failedCount,
            when: stored.createdAt ? formatRelative(stored.createdAt) : "",
          })
        : t("review.failedNoOutput", { count: failedCount }),
      action:
        runStep && node
          ? { label: t("review.retryFailed"), onClick: () => runStep(node.id) }
          : undefined,
    };
  } else if (instance?.state === "running" || instance?.state === "queued") {
    banner = {
      kind: "running",
      text: t("review.running", { step: stepTitle }),
    };
  } else if (instance?.state === "stale" && output) {
    banner = {
      kind: "outOfDate",
      text: t("review.outOfDate"),
      action:
        runStep && node
          ? {
              label: t("review.runStep", { step: stepTitle }),
              onClick: () => runStep(node.id),
            }
          : undefined,
    };
  }

  let empty: ReviewView["empty"] = null;
  if (!target) {
    empty = {
      text: t("review.nothing"),
      action: input.runAll
        ? { label: t("review.run"), onClick: input.runAll }
        : undefined,
    };
  } else if (
    statesLoaded &&
    node &&
    output === null &&
    !stored.loading &&
    failed.length === 0 &&
    !stored.error
  ) {
    empty = {
      text: t("review.noOutput"),
      action: runStep
        ? {
            label: t("review.runStep", { step: stepTitle }),
            onClick: () => runStep(node.id),
          }
        : undefined,
    };
  }

  const outputs = React.useMemo(
    () => graphReviewableOutputs(nodes, edges, artifactTypes),
    [artifactTypes, edges, nodes],
  );

  return {
    workspaceId,
    state,
    dispatch,
    stepTitle,
    outputTitle,
    outputs,
    current: target ? { nodeId: target.nodeId, port: target.port } : null,
    onPickOutput: input.openOutput,
    unit: pairing?.unit ?? "item",
    levels: pairing?.levels ?? [],
    sourceLevel,
    onPickSource: (level) => setPickedLevel({ key: outputKey, level }),
    entryAt,
    previewKindOf,
    thumbnailOf,
    banner,
    empty,
    onShowOnCanvas: node ? () => input.showStep(node.id) : undefined,
  };
}
