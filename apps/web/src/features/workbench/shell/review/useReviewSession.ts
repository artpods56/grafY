"use client";

import * as React from "react";
import useSWR, { preload, useSWRConfig } from "swr";

import {
  createArtifact,
  createdArtifactToRef,
  getInstanceResult,
  getOutputChecks,
  putOutputChecks,
  type ArtifactOutputValue,
  type ArtifactRef,
  type ArtifactTypeSpec,
  type InstanceHistoryEntry,
  type NodeRegistry,
  type NodeSpec,
  type OutputCheck,
  type OutputCheckList,
  type SavedGraphNode,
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
import { fieldDisplayTitle, schemaFields } from "../../config-ui/config-schema";
import type { GraphCommand } from "../../authoring/graph-document";
import { createUuid } from "../../authoring/uuid";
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
import { TABLE_APPLY_DECISIONS_OPERATOR_ID } from "../stage/stage-sources";
import {
  checkWrite,
  itemIdentities,
  itemMarks,
  reviewSubsets,
  stripMarks,
  type ItemIdentity,
  type ReviewSubsets,
} from "./checks-model";
import {
  LIST_CORRECTIONS_OPERATOR,
  VALUE_CORRECTIONS_OPERATOR,
  entryFor,
  findCorrectionsStep,
  isCorrectionsOperator,
  itemCorrections,
  orphanSlots,
  planAddCorrectionsStep,
  planKeepCorrection,
  planRemoveCorrections,
  planSaveCorrection,
  stepsFrom,
  type CorrectionsDocument,
  type ItemCorrection,
} from "./corrections-commands";
import {
  alignEarlier,
  compareChoices,
  earlierItemAt,
  formatWhen,
  lengthNote,
  resolveCompareEntry,
  settingsSnapshot,
  COMPARE_PREVIOUS,
  type SettingsNames,
} from "./compare-model";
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
import { reviewEditorFor } from "./ReviewEditor";
import {
  initialReviewState,
  itemIndexAt,
  reviewReducer,
  type ReviewAction,
  type ReviewEffect,
  type ReviewFilter,
  type ReviewState,
} from "./review-reducer";
import type {
  ReviewBanner,
  ReviewCompare,
  ReviewEditing,
  ReviewEntry,
  ReviewView,
} from "./review-view";
import {
  previewKindOfType,
  reviewableOutputs,
  type ReviewableOutput,
  type ReviewableStep,
} from "./reviewable";
import { useOutputHistory } from "./use-output-history";
import type { ReviewTarget } from "./use-review-route";

/** Marks are read again this often while Review is open (§8.4, D15). */
export const CHECKS_REFRESH_MS = 20_000;

type ChecksKey = readonly [
  "output-checks",
  string,
  string,
  string,
  string,
  string,
];

function loadChecks([
  ,
  workspaceId,
  projectId,
  graphId,
  nodeId,
  port,
]: ChecksKey) {
  return getOutputChecks(workspaceId, projectId, { graphId, nodeId, port });
}

/** What Review needs from the Workbench to save corrections (§8.3). */
export interface ReviewCorrectionsHost {
  /** The open Graph as the document holds it. */
  readonly document: CorrectionsDocument;
  /** `edit_project` with a confirmed head (C-3). */
  readonly canEdit: boolean;
  readonly offline: boolean;
  /** One batch (C-4). May return a tracked commit promise. */
  readonly apply: (
    commands: readonly GraphCommand[],
  ) => void | Promise<unknown>;
  /** A new step one cell right of the producer, bound to `T`. */
  readonly newStepBeside: (
    spec: NodeSpec,
    besideNodeId: string,
    bindings: Readonly<Record<string, { id: string; schema_version: number }>>,
  ) => SavedGraphNode | null;
  /** The Corrections step was added: hold it once Review closes. */
  readonly onStepAdded: (nodeId: string) => void;
  /**
   * "Correction saved.", with the steps it put out of date: the Run status
   * names them, so the notice does not count them a second time.
   */
  readonly onSaved: (outOfDate: readonly string[]) => void;
  readonly onError: (message: string) => void;
}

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

/**
 * The Graph's reviewable outputs (§8.1), for the picker, the switch and the
 * clicks.
 *
 * A decision queue is left out. Its `resolved` port is the same table with the
 * answers applied and its `decisions` port is the audit trail, so Review over
 * either is a second reading of records the queue already walks one at a time,
 * with its own header, filters, and Save. The step stays in `reviewableSteps`
 * — the Runs panel's "What changed" reports a queue that ran.
 */
export function graphReviewableOutputs(
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  artifactTypes: readonly ArtifactTypeSpec[],
): ReviewableOutput[] {
  const queueIds = new Set(
    nodes
      .filter(
        (node) =>
          node.data.spec.operator_id === TABLE_APPLY_DECISIONS_OPERATOR_ID,
      )
      .map((node) => node.id),
  );
  const steps = reviewableSteps(nodes, edges).filter(
    (step) => !queueIds.has(step.id),
  );
  return reviewableOutputs(steps, artifactTypes);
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
  /** Turns Compare on with a history entry, or off. */
  readonly setCompare?: (compare: string | null) => void;
  /** Who is reading, so Compare says "you". */
  readonly currentUserId?: string | null;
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
  /** Saving corrections; absent where nothing can be corrected. */
  readonly corrections?: ReviewCorrectionsHost;
  /** Checked marks can be written (`edit_project`). */
  readonly canCheck?: boolean;
  /** Opens straight in the editor (Duplicate & Edit on an output card). */
  readonly initialEdit?: boolean;
  /** The editor was opened (or could not be): `initialEdit` is spent. */
  readonly onInitialEditDone?: () => void;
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
  const currentOutput =
    stored.outputs.find((candidate) => candidate.port === port)?.value ?? null;

  // The step's earlier outputs (B7), for Compare and a run's output.
  const historyRead = useOutputHistory({
    workspaceId,
    projectId,
    graphId,
    nodeId: target && node ? nodeId : null,
    fingerprint,
  });
  const entries = historyRead.data?.entries ?? NO_ENTRIES;
  const historyLoaded =
    historyRead.data !== undefined || historyRead.error !== undefined;
  const historyId = target?.history ?? null;
  const viewingHistory = historyId !== null;
  const historyEntry = React.useMemo(
    () =>
      historyId === null
        ? null
        : (entries.find((entry) => entry.id === historyId) ?? null),
    [entries, historyId],
  );
  // Open output shows that run's output in place of the current one.
  const output = React.useMemo(
    () =>
      historyId === null
        ? currentOutput
        : (historyEntry?.outputs?.[port] ?? null),
    [currentOutput, historyEntry, historyId, port],
  );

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

  // --- Corrections and Checked marks (§8.3, §8.4) ------------------------
  const identities = React.useMemo<ItemIdentity[]>(
    () => (output ? itemIdentities(output) : []),
    [output],
  );
  const host = input.corrections;
  const doc = host?.document ?? null;
  // A Corrections step's own output already holds the corrections; they are
  // made on its producer's output.
  const ownIsCorrections = node
    ? isCorrectionsOperator(node.data.spec.operator_id)
    : false;
  const step = React.useMemo(
    () =>
      doc && node && !ownIsCorrections && !viewingHistory
        ? findCorrectionsStep(doc, node.id, port)
        : null,
    [doc, node, ownIsCorrections, port, viewingHistory],
  );
  const corrections = React.useMemo<(ItemCorrection | null)[]>(
    () => itemCorrections(step, identities),
    [identities, step],
  );
  const orphans = React.useMemo(
    () => (output ? orphanSlots(step, identities) : []),
    [identities, output, step],
  );

  const checksKey: ChecksKey | null =
    target && projectId && graphId && !viewingHistory
      ? ["output-checks", workspaceId, projectId, graphId, nodeId, port]
      : null;
  const checks = useSWR(checksKey, loadChecks, {
    refreshInterval: CHECKS_REFRESH_MS,
  });
  const checkList = checks.data?.checks ?? NO_CHECKS;
  const marks = React.useMemo(
    () => itemMarks(identities, checkList),
    [checkList, identities],
  );
  const subsets = React.useMemo<ReviewSubsets>(
    () => reviewSubsets(marks, corrections),
    [corrections, marks],
  );
  const subsetsRef = React.useRef(subsets);
  React.useLayoutEffect(() => {
    subsetsRef.current = subsets;
  });

  /** The draft being edited, in browser memory only (C-6). */
  const draftRef = React.useRef<Record<string, unknown> | null>(null);

  // --- The reducer, its effects run here (A4) ---------------------------
  const outputKey = target
    ? `${target.nodeId}:${target.port}:${target.history ?? ""}`
    : "";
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
  const identitiesRef = React.useRef(identities);
  const correctionsRef = React.useRef(corrections);
  React.useLayoutEffect(() => {
    pairingRef.current = pairing;
    identitiesRef.current = identities;
    correctionsRef.current = corrections;
  });
  const reviewSessionKey = `${workspaceId}\0${projectId ?? ""}\0${graphId ?? ""}\0${outputKey}`;
  const sessionGenerationRef = React.useRef(1);
  const mountedRef = React.useRef(true);
  React.useLayoutEffect(() => {
    sessionGenerationRef.current += 1;
  }, [reviewSessionKey]);
  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      sessionGenerationRef.current += 1;
    };
  }, []);
  const { mutate: mutateCache } = useSWRConfig();
  const actionsRef = React.useRef<{
    putCheck: (item: number, checked: boolean) => void;
    submit: (item: number, addStep: boolean) => Promise<void>;
  } | null>(null);

  // SWR's mutate is stable; the response object is not, and `dispatch`
  // must not change every render (its effects would loop).
  const mutateUpstream = upstream.mutate;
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
            const ref = current.items[itemIndexAt(stateRef.current, at)];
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
          void mutateUpstream();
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
        case "putCheck":
          actionsRef.current?.putCheck(effect.item, effect.checked);
          return;
        case "submitCorrection":
          void actionsRef.current?.submit(effect.item, effect.addStep);
          return;
      }
    },
    [
      graphId,
      mutateCache,
      nodeId,
      mutateUpstream,
      previewKindOf,
      projectId,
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
    (viewingHistory
      ? historyLoaded
      : fingerprint === null || !stored.loading || output !== null);
  const count = pairing?.items.length ?? 0;
  const errorMessage = stored.error ? stored.error.message : null;
  React.useEffect(() => {
    if (!target) return;
    if (errorMessage !== null && output === null) {
      dispatch({ type: "loadFailed", message: null });
      return;
    }
    if (!ready) return;
    dispatch({
      type: "loaded",
      count,
      failedCount: failed.length,
      subsets: subsetsRef.current,
    });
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

  const correctionLabel = React.useCallback(
    (item: number): string => {
      const mark = marks[item];
      if (mark?.by) {
        return t("review.correctedBy", {
          name: mark.by,
          when: formatRelative(mark.at),
        });
      }
      return t("review.corrected");
    },
    [marks],
  );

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
      const item = itemIndexAt(state, index);
      const level = pairing?.levels.find((c) => c.key === sourceLevel);
      const correction = corrections[item] ?? null;
      return {
        output: pairing?.items[item] ?? null,
        source: level?.refs[item] ?? null,
        sourceAligned: level?.aligned ?? false,
        failure: null,
        reading: pairing?.items[item] ?? null,
        correction: correction
          ? {
              ref: correction.ref,
              label: correctionLabel(item),
              newReading: correction.newReading,
            }
          : null,
        mark: marks[item] ?? null,
      };
    },
    [correctionLabel, corrections, failed, marks, pairing, sourceLevel, state],
  );

  const marksAt = React.useCallback(
    (index: number) => {
      if (state.filter === "failed") return null;
      const item = itemIndexAt(state, index);
      if (item < 0) return null;
      return stripMarks(marks[item] ?? null, corrections[item] ?? null);
    },
    [corrections, marks, state],
  );

  const thumbLevel =
    pairing?.levels.find((level) => level.aligned && level.visual) ?? null;
  const thumbnailOf = React.useCallback(
    (index: number): string | null => {
      const item = itemIndexAt(state, index);
      const ref =
        state.filter === "failed"
          ? (failed[index]?.ref ?? null)
          : (thumbLevel?.refs[item] ?? pairing?.items[item] ?? null);
      return ref ? thumbnailUrl(workspaceId, ref, previewKindOf(ref)) : null;
    },
    [failed, pairing, previewKindOf, state, thumbLevel, workspaceId],
  );

  // --- Writing marks and corrections ------------------------------------
  const writeChecks = (writes: ReturnType<typeof checkWrite>[]) => {
    if (!checksKey || !projectId || !graphId) return;
    const address = { graphId, nodeId, port };
    const now = new Date().toISOString();
    const optimistic = (current?: OutputCheckList): OutputCheckList => {
      const keys = new Set(writes.map((write) => write.item_key));
      const kept = (current?.checks ?? []).filter(
        (check) => !keys.has(check.item_key),
      );
      const added: OutputCheck[] = writes.flatMap((write) =>
        write.seen_artifact_id
          ? [
              {
                item_key: write.item_key,
                source_sequence_id: write.source_sequence_id ?? null,
                seen_artifact_id: write.seen_artifact_id,
                checked_by: null,
                checked_at: now,
              },
            ]
          : [],
      );
      return { checks: [...kept, ...added] };
    };
    void mutateCache(
      checksKey,
      async () => {
        await putOutputChecks(workspaceId, projectId, address, writes);
        return getOutputChecks(workspaceId, projectId, address);
      },
      { optimisticData: optimistic, rollbackOnError: true, revalidate: false },
    ).catch(() => host?.onError(t("review.checkFailed")));
  };

  const applyCorrections = (commands: readonly GraphCommand[]) => {
    if (!host?.canEdit || host.offline || commands.length === 0) return;
    void (async () => {
      try {
        await host.apply(commands);
      } catch (error: unknown) {
        host.onError(
          error instanceof Error && error.message
            ? error.message
            : t("review.saveFailed"),
        );
      }
    })();
  };
  const newOriginId = () => `origin-${createUuid()}`;

  type SaveCorrectionOutcome = "saved" | "stale" | "failed";

  const makeTargetGuard = (
    item: number,
    readingArtifactId: string,
    baseCorrectionArtifactId: string | null,
    itemKey: string,
  ) => {
    const started = {
      generation: sessionGenerationRef.current,
      workspaceId,
      projectId,
      graphId,
      nodeId,
      port,
      history: target?.history ?? null,
      item,
      readingArtifactId,
      baseCorrectionArtifactId,
      itemKey,
    };
    return (options?: { readonly checkBaseCorrection?: boolean }) => {
      const current = live.current;
      if (
        !mountedRef.current ||
        sessionGenerationRef.current !== started.generation ||
        current.workspaceId !== started.workspaceId ||
        current.projectId !== started.projectId ||
        current.graphId !== started.graphId ||
        current.target?.nodeId !== started.nodeId ||
        current.target?.port !== started.port ||
        (current.target?.history ?? null) !== started.history
      ) {
        return false;
      }
      const liveReading = pairingRef.current?.items[started.item];
      const liveIdentity = identitiesRef.current[started.item];
      if (
        !liveReading ||
        liveReading.artifact_id !== started.readingArtifactId ||
        !liveIdentity ||
        liveIdentity.key !== started.itemKey ||
        liveIdentity.readingId !== started.readingArtifactId
      ) {
        return false;
      }
      if (options?.checkBaseCorrection) {
        const liveBaseCorrectionId =
          correctionsRef.current[started.item]?.ref.artifact_id ?? null;
        if (liveBaseCorrectionId !== started.baseCorrectionArtifactId) {
          return false;
        }
      }
      return true;
    };
  };

  const hasNode = node !== null;
  const submit = async (item: number, addStep: boolean) => {
    const draft = draftRef.current;
    const identity = identities[item];
    const reading = pairing?.items[item];
    const fail = (message?: string) =>
      dispatch({
        type: "saveFailed",
        message: message || t("review.saveFailed"),
      });
    if (!host || !host.canEdit || host.offline || !draft || !identity) {
      fail();
      return;
    }
    if (!reading || !hasNode || !pairing) {
      fail();
      return;
    }
    const current = corrections[item] ?? null;
    const isTargetCurrent = makeTargetGuard(
      item,
      reading.artifact_id,
      current?.ref.artifact_id ?? null,
      identity.key,
    );
    try {
      const created = await createArtifact(workspaceId, {
        artifact_type: reading.artifact_type,
        schema_version: reading.schema_version,
        payload: draft,
        // Editing twice keeps the chain: the new text derives from the last.
        derived_from_artifact_id:
          current?.ref.artifact_id ?? reading.artifact_id,
        title: t(
          pairing.unit === "page"
            ? "review.correctionTitle.page"
            : "review.correctionTitle.item",
          {
            output:
              live.current.nodes
                .find((candidate) => candidate.id === nodeId)
                ?.data.spec.outputs.find((candidate) => candidate.name === port)
                ?.title ?? port,
            index: item + 1,
          },
        ),
      });
      if (!isTargetCurrent()) return;
      if (!isTargetCurrent({ checkBaseCorrection: true })) {
        fail(t("review.saveFailed"));
        return;
      }
      const ref = createdArtifactToRef(created);
      const outcome = await saveCorrection(item, ref, addStep, isTargetCurrent);
      if (outcome !== "saved") {
        if (outcome === "failed" && isTargetCurrent()) fail();
        return;
      }
      if (!isTargetCurrent()) return;
      draftRef.current = null;
      dispatch({ type: "saved" });
    } catch (error) {
      if (isTargetCurrent()) {
        fail(error instanceof Error ? error.message : undefined);
      }
    }
  };

  /**
   * Keeps `ref` as item `item`'s correction in one batch (§8.3): into the
   * Corrections step, or a new one when `addStep`. Awaits tracked persistence
   * before marking the page checked or notifying `onSaved`.
   */
  const saveCorrection = async (
    item: number,
    ref: ArtifactRef,
    addStep: boolean,
    isTargetCurrent?: (options?: {
      readonly checkBaseCorrection?: boolean;
    }) => boolean,
  ): Promise<SaveCorrectionOutcome> => {
    const identity = identities[item];
    const reading = pairing?.items[item];
    const liveHost = live.current.corrections;
    if (!liveHost || !liveHost.canEdit || liveHost.offline || !identity) {
      return "failed";
    }
    if (!reading || !hasNode || !pairing) return "failed";
    const stillCurrent =
      isTargetCurrent ??
      makeTargetGuard(
        item,
        reading.artifact_id,
        corrections[item]?.ref.artifact_id ?? null,
        identity.key,
      );
    if (!stillCurrent()) return "stale";
    if (!stillCurrent({ checkBaseCorrection: true })) return "failed";
    {
      const liveDoc = liveHost.document;
      const liveStep = findCorrectionsStep(liveDoc, nodeId, port);
      let commands: GraphCommand[];
      let added: string | null = null;
      if (liveStep) {
        const slot = itemCorrections(liveStep, identities)[item]?.slot ?? null;
        commands = planSaveCorrection(
          liveStep,
          slot,
          ref,
          entryFor(identity),
          newOriginId,
        );
      } else if (addStep) {
        const operator = pairing.isList
          ? LIST_CORRECTIONS_OPERATOR
          : VALUE_CORRECTIONS_OPERATOR;
        const spec = registry?.nodes.find(
          (candidate) => candidate.operator_id === operator,
        );
        const stepNode = spec
          ? liveHost.newStepBeside(spec, nodeId, {
              T: {
                id: reading.artifact_type,
                schema_version: reading.schema_version,
              },
            })
          : null;
        if (!stepNode) return "failed";
        added = stepNode.id;
        commands = planAddCorrectionsStep({
          doc: liveDoc,
          producerId: nodeId,
          port,
          isList: pairing.isList,
          node: stepNode,
          ref,
          entry: entryFor(identity),
          newEdgeId: () => `edge-${createUuid()}`,
          newOriginId,
        });
      } else {
        return "failed";
      }
      await liveHost.apply(commands);
      if (!stillCurrent()) return "stale";
      // Saving a correction marks the page, on the reading it corrected (§8.4).
      writeChecks([checkWrite(identity, identity.readingId)]);
      // The step itself (new or not) and everything after it go out of date;
      // the producer stays up to date.
      const outOfDate = liveStep
        ? stepsFrom(liveStep.nodeId, liveDoc.edges)
        : stepsFrom(nodeId, liveDoc.edges).filter((id) => id !== nodeId);
      liveHost.onSaved(outOfDate);
      if (added) liveHost.onStepAdded(added);
      return "saved";
    }
  };

  React.useLayoutEffect(() => {
    actionsRef.current = {
      putCheck: (item, checked) => {
        const identity = identities[item];
        if (!identity || !input.canCheck) return;
        writeChecks([
          checkWrite(identity, checked ? identity.readingId : null),
        ]);
      },
      submit,
    };
  });

  // The filters follow the marks as they change (own writes, 20 s re-reads).
  const subsetsKey = JSON.stringify(subsets);
  React.useEffect(() => {
    if (stateRef.current.phase.kind === "loading") return;
    dispatch({ type: "marks", subsets: subsetsRef.current });
  }, [dispatch, subsetsKey]);

  // A peer's correction to the page being edited raises a conflict (§8.5).
  const currentItem =
    state.filter === "failed" ? -1 : itemIndexAt(state, state.index);
  const shownCorrection = corrections[currentItem]?.ref ?? null;
  const editingPhase =
    state.phase.kind === "editing" ||
    state.phase.kind === "saving" ||
    state.phase.kind === "confirmStep" ||
    state.phase.kind === "conflict";
  const shownCorrectionId = shownCorrection?.artifact_id ?? null;
  const currentReading = pairing?.items[currentItem] ?? null;
  // What the editor opened on stays put while it is open, so a peer's save
  // never swaps the text under a draft.
  const [editBase, setEditBase] = React.useState<{
    item: number;
    ref: ArtifactRef | null;
  } | null>(null);
  if (editingPhase && (!editBase || editBase.item !== currentItem)) {
    setEditBase({ item: currentItem, ref: shownCorrection ?? currentReading });
  } else if (!editingPhase && editBase) {
    setEditBase(null);
  }
  const seenCorrection = React.useRef<{
    item: number;
    id: string | null;
  } | null>(null);
  React.useEffect(() => {
    if (!editingPhase) {
      seenCorrection.current = null;
      return;
    }
    const seen = seenCorrection.current;
    if (!seen || seen.item !== currentItem) {
      seenCorrection.current = { item: currentItem, id: shownCorrectionId };
      return;
    }
    if (seen.id !== shownCorrectionId && state.phase.kind === "editing") {
      seenCorrection.current = { ...seen, id: shownCorrectionId };
      dispatch({
        type: "peerCorrected",
        name: marks[currentItem]?.by ?? "",
      });
    }
  }, [
    currentItem,
    dispatch,
    editingPhase,
    marks,
    shownCorrectionId,
    state.phase.kind,
  ]);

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
  if (viewingHistory) {
    banner = {
      kind: "history",
      text: historyEntry
        ? t("review.history", { when: formatWhen(historyEntry.recorded_at) })
        : t("review.readOnly"),
    };
  } else if (itemsFailed) {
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
  } else if (viewingHistory && historyLoaded && output === null) {
    empty = { text: t("review.compare.gone") };
  } else if (
    statesLoaded &&
    node &&
    !viewingHistory &&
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

  // --- Edit (§8.2 Output pane) --------------------------------------------
  const readingSpec = currentReading
    ? artifactTypes.find(
        (spec) =>
          spec.key.id === currentReading.artifact_type &&
          spec.key.schema_version === currentReading.schema_version,
      )
    : undefined;
  const correctable =
    currentReading !== null &&
    readingSpec?.authorable === true &&
    reviewEditorFor(currentReading) !== null;
  const editable =
    host !== undefined &&
    node !== null &&
    !viewingHistory &&
    !ownIsCorrections &&
    currentReading !== null;
  const canStartEdit = editable && host.canEdit && correctable && !host.offline;
  let editing: ReviewEditing | undefined;
  if (host && editable) {
    const canEdit = host.canEdit;
    editing = {
      available: canEdit && correctable,
      disabled: host.offline,
      reason: !correctable
        ? t("review.noEditor")
        : canEdit && host.offline
          ? t("review.offline")
          : null,
      hasStep: step !== null,
      producerTitle: stepTitle,
      base: editBase?.ref ?? null,
      onDraft: (payload) => {
        draftRef.current = payload;
      },
    };
  }

  // Duplicate & Edit on an output card opens straight in the editor, once.
  const initialEdit = input.initialEdit ?? false;
  React.useEffect(() => {
    // The live state: a new output resets to loading in an earlier effect.
    if (!initialEdit || stateRef.current.phase.kind !== "reading") return;
    if (canStartEdit) dispatch({ type: "edit" });
    live.current.onInitialEditDone?.();
  }, [canStartEdit, dispatch, initialEdit, state.phase.kind]);

  const correctionActions =
    host && step && currentItem >= 0
      ? {
          remove: () => {
            const found = corrections[currentItem];
            if (found)
              applyCorrections(
                planRemoveCorrections(step, [found.slot], newOriginId),
              );
          },
          keep: () => {
            const found = corrections[currentItem];
            const identity = identities[currentItem];
            if (found && identity)
              applyCorrections(
                planKeepCorrection(step, found.slot, identity.readingId),
              );
          },
          useNew: () => {
            const found = corrections[currentItem];
            if (found)
              applyCorrections(
                planRemoveCorrections(step, [found.slot], newOriginId),
              );
          },
        }
      : undefined;

  // --- Compare (§7.6) -------------------------------------------------------
  const nodeSpecs = registry?.nodes;
  const names = React.useMemo<SettingsNames>(() => {
    const titles = new Map<string, Map<string, string>>();
    const specOf = (id: string) =>
      nodeSpecs?.find((spec) => spec.operator_id === id);
    return {
      operatorTitle: (id) => specOf(id)?.title ?? null,
      fieldTitle: (id, field) => {
        let fields = titles.get(id);
        if (!fields) {
          fields = new Map(
            schemaFields(specOf(id)?.config_schema).map((entry) => [
              entry.name,
              fieldDisplayTitle(entry),
            ]),
          );
          titles.set(id, fields);
        }
        return fields.get(field) ?? null;
      },
    };
  }, [nodeSpecs]);
  const nowEntry = entries.find((entry) => entry.current) ?? null;
  const nowSettings = React.useMemo(
    () => settingsSnapshot(nowEntry?.settings),
    [nowEntry],
  );
  const currentUserId = input.currentUserId ?? null;
  const choices = React.useMemo(
    () => compareChoices({ entries, nowSettings, names, currentUserId, port }),
    [currentUserId, entries, names, nowSettings, port],
  );
  const compareValue = viewingHistory ? null : (target?.compare ?? null);
  const compareEntry = React.useMemo(
    () => resolveCompareEntry(entries, compareValue, port),
    [compareValue, entries, port],
  );
  const earlierValue = compareEntry?.outputs?.[port] ?? null;
  const alignment = React.useMemo(
    () => (earlierValue && output ? alignEarlier(earlierValue, output) : []),
    [earlierValue, output],
  );
  const earlierItem = (item: number): ArtifactRef | null =>
    earlierValue && item >= 0
      ? earlierItemAt(earlierValue, alignment, item)
      : null;
  const [confirmEarlier, setConfirmEarlier] = React.useState<{
    readonly item: number;
    readonly artifact: ArtifactRef;
  } | null>(null);
  const comparedChoice = compareEntry
    ? (choices.find((choice) => choice.id === compareEntry.id) ?? null)
    : null;
  let compareNote: string | null = null;
  if (
    compareValue &&
    historyLoaded &&
    !historyRead.isValidating &&
    !compareEntry
  ) {
    compareNote = t(
      compareValue === COMPARE_PREVIOUS
        ? "review.compare.none"
        : "review.compare.gone",
    );
  } else if (earlierValue && output) {
    compareNote = lengthNote(earlierValue, output);
  }
  const earlierHere = earlierItem(currentItem);
  const canUseEarlier =
    host !== undefined &&
    host.canEdit &&
    !host.offline &&
    !ownIsCorrections &&
    earlierHere !== null &&
    earlierHere.artifact_id !==
      (shownCorrection ?? currentReading)?.artifact_id;
  const setCompare = input.setCompare;
  const compare: ReviewCompare | undefined =
    setCompare && !viewingHistory && output
      ? {
          choices,
          available: choices.some((choice) => !choice.current),
          selectedId: compareEntry?.id ?? null,
          on: compareValue !== null,
          pick: setCompare,
          earlierLabel: comparedChoice
            ? comparedChoice.earlierSummary
              ? t("review.compare.earlierHead", {
                  when: comparedChoice.when,
                  changes: comparedChoice.earlierSummary,
                })
              : t("review.compare.earlierAt", { when: comparedChoice.when })
            : t("review.compare.earlier"),
          nowLabel: nowEntry
            ? t("review.compare.nowAt", {
                when: formatWhen(nowEntry.recorded_at),
              })
            : t("review.compare.now"),
          note: compareNote,
          earlierAt: (index) =>
            state.filter === "failed"
              ? null
              : earlierItem(itemIndexAt(state, index)),
          useEarlier: canUseEarlier
            ? () => {
                if (step) {
                  void saveCorrection(currentItem, earlierHere, false)
                    .then((outcome) => {
                      if (outcome === "failed") {
                        host?.onError(t("review.saveFailed"));
                      }
                    })
                    .catch((error: unknown) => {
                      host?.onError(
                        error instanceof Error && error.message
                          ? error.message
                          : t("review.saveFailed"),
                      );
                    });
                } else {
                  setConfirmEarlier({
                    item: currentItem,
                    artifact: earlierHere,
                  });
                }
              }
            : undefined,
          confirm: {
            open: confirmEarlier !== null,
            onConfirm: () => {
              const pending = confirmEarlier;
              setConfirmEarlier(null);
              if (pending === null) return;
              void saveCorrection(pending.item, pending.artifact, true)
                .then((outcome) => {
                  if (outcome === "failed") {
                    host?.onError(t("review.saveFailed"));
                  }
                })
                .catch((error: unknown) => {
                  host?.onError(
                    error instanceof Error && error.message
                      ? error.message
                      : t("review.saveFailed"),
                  );
                });
            },
            onCancel: () => setConfirmEarlier(null),
          },
        }
      : undefined;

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
    marksAt,
    editing,
    corrections: correctionActions,
    canCheck: Boolean(input.canCheck && output && !viewingHistory),
    compare,
    readOnly: viewingHistory,
    orphans:
      step && orphans.length > 0 && host?.canEdit
        ? {
            count: orphans.length,
            remove: () =>
              applyCorrections(
                planRemoveCorrections(step, orphans, newOriginId),
              ),
          }
        : null,
  };
}

const NO_CHECKS: readonly OutputCheck[] = [];
const NO_ENTRIES: readonly InstanceHistoryEntry[] = [];
