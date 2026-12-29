import {
  ADD_PYTHON_INPUT,
  PYTHON_OPERATOR,
} from "../authoring/python-editor/python-input";
import { areaStepInput } from "./area-step-model";
import { isSelectArea } from "../authoring/tiff-window-commands";
import {
  type ActiveRunSummary,
  type ArtifactRef,
  type NodeRegistry,
  type PlacedLibraryItem,
} from "@/lib/api";
import {
  artifactInlineContentUrl,
  artifactThumbnailUrl,
} from "@/lib/api/artifacts";
import type { ThumbnailEdge } from "@/lib/api/contract";
import { imagePath, imageThumbnailUrl } from "@/lib/api/images";
import { pdfPageUrl, pdfPath } from "@/lib/api/pdf";
import { t } from "@/lib/i18n";
import {
  artifactTypeFor,
  cardArtifactRefs,
  declaredArtifactContentType,
  isGeoMapArtifact,
  isImageArtifact,
  isTableArtifact,
  originBelongsToCard,
  type ArtifactCardValue,
} from "../artifacts/artifact-card";
import type { PdfPageInfoState } from "../artifacts/use-pdf-page-infos";
import { artifactTypeKey } from "../artifacts/artifact-type-key";
import { formatArtifactTypeLabel } from "../artifacts/artifact-type-label";
import {
  ARTIFACT_CARD_OUTPUT_HANDLE,
  artifactCardConnectionValue,
  type ArtifactCardConnection,
} from "../artifacts/artifact-connections";
import type { ArtifactOriginEdge } from "../artifacts/artifact-origin-edge";
import {
  CARD_INPUT_HANDLE_ID,
  type ArtifactCardCanvasState,
  type ArtifactCardEdge,
  type ArtifactCardNode,
  type CanvasWorkflowNode,
} from "../artifacts/card-presentation";
import { singleInputRef } from "./single-input-ref";
import {
  effectivePortShape,
  isServiceProviderNode,
  portArtifactType,
  portMetaForPort,
  resolvedPortArtifactType,
  workflowNodeIsSupported,
  type GraphConnection,
  type NodeExecution,
  type WorkflowEdge,
  type WorkflowNode,
  type WorkflowNodeConfig,
} from "../authoring/types";
import {
  formatLibraryByteSize,
  libraryFileDisplayName,
  libraryTypeTitles,
} from "../artifacts/side-panel/library-tree";
import type { CellConnectionEnds } from "../cell-canvas/CellCanvas";
import type { CellCardPipeRemoveAction } from "../cell-canvas/CellPipeInspector";
import type { TableColumnFetchScope } from "../config-ui/table-columns";
import type {
  ArtifactCardSurfaceData,
  CellExecutionAppendixOutput,
  CellExecutionAppendixSpec,
  CellRemotePeerState,
  CellSelectionSnapshot,
} from "../cell-canvas/cell-contracts";
import { artifactTypeColor } from "../config-ui/nodes.css";
import {
  targetPortId,
  targetPortParts,
} from "../cell-canvas/cell-adapter-shared";
import { appendixExpandedHeightCells } from "../cell-canvas/cell-operator-adapter";
import { correctionCounts } from "./review/corrections-commands";
import {
  cellGraphFromAuthoredDocument,
  cellOriginFromWorld,
  frameCardId,
  graphCommandsFromCellDeleteForDocument,
  graphIdOfFrameCard,
  type CellNodeRunState,
  type CellNodeSecretState,
  type CellOriginLink,
  type CellPipeMetadata,
  type CellCardImages,
  type CellCardMetadata,
} from "../cell-canvas/cell-document-adapter";
import { CELL_SIZE } from "../cell-canvas/cell-model";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../authoring/graph-document";
import { callPathsByGraph } from "../authoring/project-graphs";
import type { ResolvedGraphSemantics } from "../authoring/graph-semantics";
import {
  changeOriginCardReferences,
  removeOriginSlots,
} from "../artifacts/origin-card-commands";
import {
  instanceKeyText,
  type PresenceParticipant,
  type RoomInstanceState,
} from "../collaboration/protocol";
import { presenceLabel } from "../collaboration/presence-label";
import {
  isAgentParticipant,
  participantFocusNodeIds,
} from "../collaboration/presence-people";
import { actorColor } from "../collaboration/remote-selection";
import type { FailureContext } from "./run/failure-copy";
import {
  liveProgressFor,
  type CellLiveProgressHistory,
} from "../cell-canvas/live-progress";
import { readFailureCopy, type ServerFailure } from "./run/read-failure";
import type { CanvasSelection } from "../authoring/workbench-canvas-selection";
import { bindableInputPorts } from "../authoring/config-input-ports";

export function cellNodeStatus(
  node: WorkflowNode,
  instance: RoomInstanceState | undefined,
  updating = false,
): Pick<CellNodeRunState, "status" | "statusLabel"> {
  const state = instance?.state ?? node.data.execution.status;
  if (
    isSelectArea(node.data.spec) &&
    (updating ||
      state === "queued" ||
      state === "running" ||
      state === "cancelling" ||
      (instance?.state === "fresh" &&
        instance.call_path.length === 0 &&
        instance.last_result_fingerprint !== null &&
        node.data.run != null &&
        node.data.run.result_fingerprint !== instance.last_result_fingerprint))
  )
    return { status: "working", statusLabel: t("status.updatingArea") };
  const isProvider = isServiceProviderNode(node.data.spec);
  // The words (§7.7): Up to date / Out of date / Not run yet / Waiting /
  // Working / Failed. Only the words change; the core draws `statusLabel`.
  switch (instance?.state ?? node.data.execution.status) {
    case "running":
    case "cancelling":
      return { status: "working", statusLabel: t("status.working") };
    case "queued":
      return { status: "working", statusLabel: t("status.waiting") };
    case "failed":
      return { status: "error", statusLabel: t("status.failed") };
    case "succeeded":
    case "fresh":
      return isProvider
        ? { status: "idle" }
        : { status: "done", statusLabel: t("status.upToDate") };
    case "stale":
      return isProvider
        ? { status: "idle" }
        : {
            status: "idle",
            statusLabel:
              instance && instance.last_result_fingerprint === null
                ? t("status.notRun")
                : t("status.outOfDate"),
          };
    default:
      if (!instance && node.data.execution.status === "idle" && !isProvider) {
        if (node.data.run?.status === "succeeded")
          return { status: "done", statusLabel: t("status.upToDate") };
        if (node.data.run?.status === "failed")
          return { status: "error", statusLabel: t("status.failed") };
      }
      return { status: "idle" };
  }
}

/** Progress and cancel for the steps on the canvas, inside the call held open. */
export interface CellLiveRunInput {
  readonly projectId: string;
  readonly callPath: readonly string[];
  readonly progress?: {
    get(key: string): CellLiveProgressHistory | undefined;
  };
  readonly runs: readonly ActiveRunSummary[];
  readonly cancellingRunIds: ReadonlySet<string>;
  readonly canCancelRun: boolean;
  readonly onCancelNodeRun: (nodeId: string) => void;
}

function sameCallPath(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return (
    left.length === right.length &&
    left.every((segment, index) => segment === right[index])
  );
}

function newestRun(runs: readonly ActiveRunSummary[]): ActiveRunSummary | null {
  let match: ActiveRunSummary | null = null;
  for (const run of runs) {
    if (!match || run.started_at > match.started_at) match = run;
  }
  return match;
}

/**
 * The run a node may cancel. A node named as a target uses the newest such
 * run. A running node that is only upstream uses the run when it is the only
 * one on this call path, which is the demand that put it to work.
 */
export function activeRunForNode(
  runs: readonly ActiveRunSummary[],
  nodeId: string,
  callPath: readonly string[],
): ActiveRunSummary | null {
  const targeted: ActiveRunSummary[] = [];
  const onView: ActiveRunSummary[] = [];
  for (const run of runs) {
    if (
      run.targets.some(
        (target) =>
          target.node_id === nodeId && sameCallPath(target.call_path, callPath),
      )
    ) {
      targeted.push(run);
    }
    if (
      run.targets.length === 0 ||
      run.targets.every((target) => sameCallPath(target.call_path, callPath))
    ) {
      onView.push(run);
    }
  }
  const sole = onView.length === 1 ? onView[0] : undefined;
  return newestRun(targeted) ?? sole ?? null;
}

function applyLiveRun(
  document: AuthoredGraphDocument,
  scene: ReturnType<typeof cellGraphFromAuthoredDocument>,
  nodeInstanceStates: Readonly<Record<string, RoomInstanceState>>,
  liveRun: CellLiveRunInput,
): ReturnType<typeof cellGraphFromAuthoredDocument> {
  const callPaths = callPathsByGraph(document.nodes, liveRun.callPath);
  const graphIds = new Map(
    document.nodes.map((node) => [node.id, node.graph_id]),
  );
  let surfaceById = scene.surfaceById;
  let changed = false;
  for (const card of scene.graph.cards) {
    if (card.status !== "working") continue;
    const surface = surfaceById[card.id];
    if (!surface || surface.kind !== "operator") continue;
    if (!changed) {
      surfaceById = { ...surfaceById };
      changed = true;
    }
    const instance = nodeInstanceStates[card.id];
    const memberGraphId = graphIds.get(card.id);
    const callPath =
      typeof memberGraphId === "string" && memberGraphId.length > 0
        ? (callPaths.get(memberGraphId) ?? [])
        : liveRun.callPath;
    const progress =
      instance && liveRun.progress
        ? liveProgressFor(
            liveRun.progress.get(
              instanceKeyText({
                project_id: liveRun.projectId,
                call_path: [...callPath],
                node_id: card.id,
                map_index: null,
              }),
            ),
            instance.fingerprint,
          )
        : null;
    const run = activeRunForNode(liveRun.runs, card.id, callPath);
    // Instance state has no cancelling value. The in-flight cancel is the
    // run id the reducer is already sending. Another node's run stays
    // cancellable while this one waits on its own request.
    const cancelling = run !== null && liveRun.cancellingRunIds.has(run.run_id);
    const canCancel =
      !cancelling && liveRun.canCancelRun && run !== null && run.cancellable;
    surfaceById[card.id] = {
      ...surface,
      ...(progress ? { progress } : {}),
      cancelling,
      canCancel,
      ...(canCancel
        ? { onCancelRun: () => liveRun.onCancelNodeRun(card.id) }
        : {}),
    };
  }
  return changed ? { ...scene, surfaceById } : scene;
}

/** Fanned card backs a sequence shows behind its first picture. */
const STACK_PEEK_LIMIT = 2;

/** First-page PNG the fanned backs and the sequence spread show for a TIFF. Pages are 0-based. */
function tiffThumbnailUrl(workspaceId: string, artifactId: string): string {
  return imageThumbnailUrl(imagePath(workspaceId, artifactId), 0);
}

/**
 * The catalog's preview kind when it lists types. `null` means the catalog is
 * empty, so the caller keeps the unit-test fallback. A listed catalog that
 * omits this type is `file`.
 */
function catalogPreviewKind(
  ref: Pick<ArtifactRef, "artifact_type" | "schema_version">,
  registry: NodeRegistry,
): "image" | "tiff" | "tiff-text" | "pdf" | "file" | "other" | null {
  if (registry.artifact_types.length === 0) return null;
  const kind =
    artifactTypeFor(ref, registry.artifact_types)?.preview_kind ?? "file";
  if (
    kind === "image" ||
    kind === "tiff" ||
    kind === "tiff-text" ||
    kind === "pdf" ||
    kind === "file"
  ) {
    return kind;
  }
  return "other";
}

function isTiffRef(ref: ArtifactRef, registry: NodeRegistry): boolean {
  const kind = catalogPreviewKind(ref, registry);
  if (kind !== null) return kind === "tiff";
  // The unit-test fallback: both scan types, the original file and the
  // preprocessed virtual raster, draw as a TIFF pane.
  return (
    ref.artifact_type === "file.tiff" ||
    ref.artifact_type === "image.virtual_raster"
  );
}

function isPdfRef(ref: ArtifactRef, registry: NodeRegistry): boolean {
  const kind = catalogPreviewKind(ref, registry);
  if (kind !== null) return kind === "pdf";
  return ref.artifact_type === "file.pdf";
}

/**
 * Unique artifact ids of single-PDF cards currently shown on the canvas
 * (both standalone cards and producer-linked cards whose run produced a PDF).
 */
export function singlePdfCardArtifactIds(
  artifactCardNodes: readonly ArtifactCardNode[],
  artifactCardEdges: readonly ArtifactCardEdge[],
  nodes: readonly WorkflowNode[],
  registry: NodeRegistry,
): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const card of artifactCardNodes) {
    const value = artifactCardConnectionValue(card, artifactCardEdges, nodes);
    const refs = cardArtifactRefs(value);
    if (refs.length !== 1) continue;
    const lead = refs[0];
    if (!lead || !isPdfRef(lead, registry) || seen.has(lead.artifact_id)) {
      continue;
    }
    seen.add(lead.artifact_id);
    ids.push(lead.artifact_id);
  }
  return ids;
}

function isTiffTextRef(ref: ArtifactRef, registry: NodeRegistry): boolean {
  const kind = catalogPreviewKind(ref, registry);
  if (kind !== null) return kind === "tiff-text";
  return (
    ref.artifact_type === "ocr.tiff_text_regions" ||
    ref.artifact_type === "ocr.tiff_recognized_text"
  );
}

/**
 * Whether a card paints this artifact's bytes as an image. A TIFF is a scan
 * the browser cannot decode, so its card uses a PNG thumbnail instead.
 */
function paintsInline(ref: ArtifactRef, registry: NodeRegistry): boolean {
  if (isTiffRef(ref, registry)) return false;
  const kind = catalogPreviewKind(ref, registry);
  if (kind === "image") return true;
  if (kind !== null) return false;
  const contentType = declaredArtifactContentType(
    artifactTypeFor(ref, registry.artifact_types),
  );
  if (contentType?.toLowerCase() === "image/tiff") return false;
  return isImageArtifact(ref, contentType);
}

/**
 * A small picture of one artifact: a card plate, a card back or a spread slot
 * shows it far below the stored size. The focus view asks for the stored
 * picture itself. `null` when the browser cannot paint the artifact.
 */
function thumbnailUrlFor(
  ref: ArtifactRef,
  workspaceId: string,
  registry: NodeRegistry,
  edge: ThumbnailEdge,
): string | null {
  if (ref.artifact_type === "image.virtual_raster") {
    return artifactThumbnailUrl(workspaceId, ref.artifact_id, edge);
  }
  if (isTiffRef(ref, registry)) {
    return tiffThumbnailUrl(workspaceId, ref.artifact_id);
  }
  if (isPdfRef(ref, registry) || paintsInline(ref, registry)) {
    return artifactThumbnailUrl(workspaceId, ref.artifact_id, edge);
  }
  return null;
}

function stackImageUrl(
  ref: ArtifactRef,
  workspaceId: string,
  registry: NodeRegistry,
): string | null {
  if (ref.artifact_type === "image.virtual_raster")
    return artifactThumbnailUrl(workspaceId, ref.artifact_id, 512);
  if (isTiffRef(ref, registry)) {
    return tiffThumbnailUrl(workspaceId, ref.artifact_id);
  }
  if (isPdfRef(ref, registry)) {
    return pdfPageUrl(pdfPath(workspaceId, ref.artifact_id), 0);
  }
  if (!paintsInline(ref, registry)) return null;
  return artifactInlineContentUrl(workspaceId, ref.artifact_id);
}

export function cardImagesFor(
  refs: readonly ArtifactRef[],
  workspaceId: string,
  registry: NodeRegistry,
  imageNaturalSizes?: ReadonlyMap<string, { width: number; height: number }>,
  pdfPageInfos?: ReadonlyMap<string, PdfPageInfoState>,
): CellCardImages {
  if (refs.length === 1 && refs[0] && isPdfRef(refs[0], registry)) {
    const lead = refs[0];
    const pdfInfo = pdfPageInfos?.get(lead.artifact_id);
    if (pdfInfo?.status === "error") {
      return {
        imageUrl: null,
        stackImageUrls: [],
        itemCount: 1,
        naturalSize: null,
      };
    }
    const imageUrl = artifactThumbnailUrl(workspaceId, lead.artifact_id, 1024);
    const pageCount = pdfInfo?.status === "ready" ? pdfInfo.pageCount : 1;
    const stackImageUrls: string[] = [];
    for (
      let page = 1;
      page < Math.min(pageCount, STACK_PEEK_LIMIT + 1);
      page += 1
    ) {
      stackImageUrls.push(
        artifactThumbnailUrl(workspaceId, lead.artifact_id, 256, page),
      );
    }
    return {
      imageUrl,
      stackImageUrls,
      itemCount: 1,
      naturalSize: imageNaturalSizes?.get(imageUrl) ?? null,
    };
  }
  const urls: string[] = [];
  for (const ref of refs.slice(0, STACK_PEEK_LIMIT + 1)) {
    // The lead fills the card plate; the rest peek out from behind it.
    const edge = urls.length === 0 ? 1024 : 256;
    const url = thumbnailUrlFor(ref, workspaceId, registry, edge);
    if (url === null) break;
    urls.push(url);
  }
  const imageUrl = urls[0] ?? null;
  const lead = refs[0];
  const naturalSize =
    imageUrl == null
      ? null
      : (imageNaturalSizes?.get(imageUrl) ??
        (lead && isTiffRef(lead, registry)
          ? (imageNaturalSizes?.get(lead.artifact_id) ?? null)
          : null));
  return {
    imageUrl,
    stackImageUrls: urls.slice(1),
    itemCount: refs.length,
    naturalSize,
  };
}

type ConfigPatch = (nodeId: string, patch: WorkflowNodeConfig) => void;

/** What a card with no result says about its producer's last run. */
function waitingProducerState(
  execution: NodeExecution | undefined,
): "working" | "failed" | undefined {
  switch (execution?.status) {
    case "queued":
    case "running":
    case "cancelling":
      return "working";
    case "failed":
      return "failed";
    default:
      return undefined;
  }
}

const APPENDIX_MIN_CELLS = 4;
const APPENDIX_ERROR_MAX_CELLS = 6;

function formatRelativeCompletedAt(
  iso: string | null | undefined,
  nowMs: number,
): string | null {
  if (!iso) return null;
  const timestamp = Date.parse(iso);
  if (!Number.isFinite(timestamp)) return null;
  const diffSeconds = Math.max(0, Math.floor((nowMs - timestamp) / 1000));
  if (diffSeconds < 45) return "Just now";
  if (diffSeconds < 3600) {
    return `${Math.max(1, Math.round(diffSeconds / 60))}m ago`;
  }
  if (diffSeconds < 86400) {
    return `${Math.round(diffSeconds / 3600)}h ago`;
  }
  return `${Math.round(diffSeconds / 86400)}d ago`;
}

function estimateErrorAppendixCells(errorText: string): number {
  const lines = errorText.split(/\r?\n/);
  const wrappedLines = lines.reduce(
    (total, line) => total + Math.max(1, Math.ceil(line.length / 42)),
    0,
  );
  if (wrappedLines <= 3) return APPENDIX_MIN_CELLS;
  if (wrappedLines <= 5) return 5;
  return APPENDIX_ERROR_MAX_CELLS;
}

/**
 * A failed step's code and detail, from the room when it knows the step. A
 * failure stored with no code is `internal`, because its raw text can name ids.
 */
function cardFailure(
  node: WorkflowNode,
  instance: RoomInstanceState | undefined,
): ServerFailure {
  if (instance)
    return {
      code: instance.error_code ?? "internal",
      detail: instance.error_detail,
    };
  return node.data.execution.failure ?? { code: "internal" };
}

export function buildAppendixSpec({
  node,
  status,
  instance,
  registry,
  workspaceId,
  nowMs,
  failureContext,
  corrected,
}: {
  node: WorkflowNode;
  status?: CellNodeRunState["status"];
  instance?: RoomInstanceState;
  registry?: NodeRegistry | null;
  workspaceId?: string | null;
  nowMs?: number;
  /** Names the ids a failure message carries (engines, other steps). */
  failureContext?: Omit<FailureContext, "step" | "nodeId">;
  /** Corrections kept for each output port, by port (§8.3 guard). */
  corrected?: ReadonlyMap<string, { count: number; stepTitle: string }>;
}): CellExecutionAppendixSpec | undefined {
  const resolvedStatus = status ?? cellNodeStatus(node, instance).status;
  const { run, layout, spec, artifactTypeBindings } = node.data;
  const currentNow = nowMs ?? Date.now();
  const savedAppendixCells =
    (layout?.appendixHeight ?? 0) > 0
      ? Math.max(
          APPENDIX_MIN_CELLS,
          Math.ceil((layout?.appendixHeight ?? 0) / CELL_SIZE),
        )
      : 0;

  if (resolvedStatus === "error") {
    // The status sentence from failure-copy (§7.4): never an id or a class
    // name; the raw text stays out of the card.
    const error = readFailureCopy(cardFailure(node, instance), {
      step: spec.title,
      nodeId: node.id,
      ...failureContext,
    }).sentence;
    const completedAtLabel =
      run?.status === "failed" &&
      (!instance?.error || instance.error === run.error)
        ? formatRelativeCompletedAt(run.created_at, currentNow)
        : null;
    return {
      kind: "error",
      title: "Run failed",
      kindBadge: "Error",
      summaryText: error,
      errorText: error,
      completedAtLabel,
      heightCells: Math.max(
        savedAppendixCells,
        estimateErrorAppendixCells(error),
      ),
    };
  }

  const runOutputs = run?.outputs ?? [];
  if (runOutputs.length === 0) return undefined;

  const specOutputs = spec?.outputs ?? [];
  const portOrder = new Map(
    specOutputs.map((port, index) => [port.name, index]),
  );
  const orderedOutputs = [...runOutputs].sort((left, right) => {
    const leftIndex = portOrder.get(left.port) ?? Number.MAX_SAFE_INTEGER;
    const rightIndex = portOrder.get(right.port) ?? Number.MAX_SAFE_INTEGER;
    return leftIndex - rightIndex;
  });
  // The tray lists ports, not invocations: a run whose transport repeats a
  // port (one entry per mapped or repeated invocation) still gets one row,
  // holding every artifact that port produced.
  const mergedOutputs: typeof orderedOutputs = [];
  for (const output of orderedOutputs) {
    const existingIndex = mergedOutputs.findIndex(
      (candidate) => candidate.port === output.port,
    );
    if (existingIndex === -1) {
      mergedOutputs.push(output);
      continue;
    }
    const existing = mergedOutputs[existingIndex]!;
    mergedOutputs[existingIndex] = {
      ...existing,
      kind: "sequence",
      artifacts: [...existing.artifacts, ...output.artifacts],
      value: existing.value ?? output.value,
    };
  }
  const catalogTypes = registry?.artifact_types ?? null;

  const outputs: CellExecutionAppendixOutput[] = mergedOutputs.map((output) => {
    const portDef = specOutputs.find(
      (candidate) => candidate.name === output.port,
    );
    const portLabel = portDef?.title?.trim() || output.port;
    const fixes = corrected?.get(output.port);
    // The raw port keeps the machine reading; its row says where the
    // corrected text is ("✎ 12 corrected · in Corrections").
    const label = fixes
      ? t("review.outputCorrected", {
          output: portLabel,
          count: fixes.count,
          step: fixes.stepTitle,
        })
      : portLabel;
    const firstArtifact = output.artifacts[0];
    const portType = portDef
      ? resolvedPortArtifactType(portDef, artifactTypeBindings)
      : null;
    const resolvedType = firstArtifact
      ? {
          id: firstArtifact.artifact_type,
          schema_version: firstArtifact.schema_version,
        }
      : output.value
        ? {
            id: output.value.artifact_type,
            schema_version: output.value.schema_version,
          }
        : portType;
    const typeLabel = resolvedType
      ? formatArtifactTypeLabel(resolvedType, catalogTypes)
      : null;
    const typeKey = resolvedType ? artifactTypeKey(resolvedType) : null;
    const colorTypeId =
      portType?.id ??
      portDef?.artifact_type_variable ??
      resolvedType?.id ??
      null;
    const toneColor = colorTypeId
      ? artifactTypeColor(colorTypeId, "") || null
      : null;
    const { source_column: source, output_column: target } = node.data.config;
    const preview: CellExecutionAppendixOutput["preview"] =
      firstArtifact && workspaceId && registry
        ? {
            workspaceId,
            refs: output.artifacts,
            kind:
              artifactTypeFor(firstArtifact, registry.artifact_types)
                ?.preview_kind ??
              (isGeoMapArtifact(firstArtifact)
                ? "map"
                : isTableArtifact(firstArtifact)
                  ? "table"
                  : null),
            columnPair:
              typeof source === "string" &&
              typeof target === "string" &&
              source &&
              target &&
              source !== target
                ? [source, target]
                : undefined,
            thumbnails: output.artifacts.slice(0, 3).flatMap((ref) => {
              const url = thumbnailUrlFor(ref, workspaceId, registry, 256);
              return url ? [url] : [];
            }),
          }
        : undefined;
    return {
      port: output.port,
      label,
      count: output.artifacts.length,
      kind: output.kind,
      typeLabel,
      typeKey,
      toneColor,
      artifactIds: output.artifacts.map((artifact) => artifact.artifact_id),
      ...(preview ? { preview } : {}),
    };
  });

  const itemCount = outputs.reduce((count, row) => count + row.count, 0);
  const itemText = `${itemCount} ${itemCount === 1 ? "item" : "items"}`;
  const summaryText =
    outputs.length > 1 ? `${outputs.length} outputs · ${itemText}` : itemText;
  return {
    kind: "output",
    title: "Outputs",
    kindBadge: "Output",
    summaryText,
    previewLines: outputs.map(
      (row) =>
        `${row.label}: ${row.count} ${row.count === 1 ? "item" : "items"}`,
    ),
    itemCount,
    outputs,
    completedAtLabel: formatRelativeCompletedAt(run?.created_at, currentNow),
    heightCells: appendixExpandedHeightCells({
      kind: "output",
      heightCells: savedAppendixCells,
      outputs,
    }),
  };
}

export function buildWorkbenchCellScene({
  workspaceId,
  document,
  registry,
  semantics,
  nodes,
  nodeInstanceStates,
  resultByNodeId,
  updatingNodeId,
  collapsedAppendices,
  configSections,
  secrets,
  engineSettingsHref,
  canRun,
  runDisabledReason,
  canvasEdges,
  artifactCardEdges,
  artifactCardNodes,
  artifactOriginEdges,
  libraryItemsByArtifactId,
  sourceNamesByArtifactId,
  imageNaturalSizes,
  pdfPageInfos,
  onRetryPdfInfo,
  onOperatorConfigChange,
  tableColumnScope,
  liveRun,
}: {
  /** Names the content route for inline pictures; without it cards stay placeholders. */
  workspaceId?: string | null;
  document: AuthoredGraphDocument;
  registry: NodeRegistry;
  semantics?: ResolvedGraphSemantics | null;
  nodes: readonly WorkflowNode[];
  nodeInstanceStates: Readonly<Record<string, RoomInstanceState>>;
  resultByNodeId?: Readonly<
    Record<string, NonNullable<WorkflowNode["data"]["run"]>>
  >;
  updatingNodeId?: string | null;
  collapsedAppendices: ReadonlySet<string>;
  /** Config sections the person opened or closed, by node, then by key. */
  configSections?: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
  /** Key statuses and the saved nodes they are bound to. */
  secrets?: CellNodeSecretState;
  /** Owners' Workspace Settings link for an empty engine port. */
  engineSettingsHref?: string;
  canRun: boolean;
  /** Shown on each operator run control while `canRun` is false. */
  runDisabledReason?: string;
  canvasEdges?: readonly WorkflowEdge[];
  artifactCardEdges?: readonly ArtifactCardEdge[];
  artifactCardNodes?: readonly ArtifactCardNode[];
  artifactOriginEdges?: readonly ArtifactOriginEdge[];
  /** The Library's files by artifact id, to name a card's single artifact. */
  libraryItemsByArtifactId?: ReadonlyMap<string, PlacedLibraryItem>;
  sourceNamesByArtifactId?: ReadonlyMap<string, string>;
  /** Decoded natural pixel dimensions by image content URL, for auto-fit cards. */
  imageNaturalSizes?: ReadonlyMap<string, { width: number; height: number }>;
  /** Loaded page counts or preview errors for single-PDF cards, by artifact id. */
  pdfPageInfos?: ReadonlyMap<string, PdfPageInfoState>;
  /** Retries a failed `/pdf/info` request for a PDF artifact. */
  onRetryPdfInfo?: (artifactId: string) => void;
  /** Writes the TIFF window fields as one configuration patch. */
  onOperatorConfigChange?: ConfigPatch;
  /** Workspace/graph fetch scope for upstream table column pickers. */
  tableColumnScope?: TableColumnFetchScope | null;
  /** Live progress and per-node cancel for the open graph. */
  liveRun?: CellLiveRunInput;
}) {
  const nodeRunState: Record<string, CellNodeRunState> = {};
  const nodeById = new Map(nodes.map((node) => [node.id, node]));
  const corrections = correctionCounts(document);
  const correctedOf = (nodeId: string) => {
    const node = nodeById.get(nodeId);
    if (!node) return undefined;
    const out = new Map<string, { count: number; stepTitle: string }>();
    for (const port of node.data.spec.outputs) {
      const found = corrections.get(`${nodeId}:${port.name}`);
      if (found) {
        out.set(port.name, {
          count: found.count,
          stepTitle: nodeById.get(found.stepId)?.data.spec.title ?? "",
        });
      }
    }
    return out.size > 0 ? out : undefined;
  };
  const pictureNodes = nodes.map((node) => {
    const retained = resultByNodeId?.[node.id];
    return node.data.run === null && retained
      ? { ...node, data: { ...node.data, run: retained } }
      : node;
  });
  const pictures = new Map(pictureNodes.map((n) => [n.id, n]));
  const titleOf = (nodeId: string) => nodeById.get(nodeId)?.data.spec.title;
  const inputTitleOf = (nodeId: string, portName: string) =>
    nodeById
      .get(nodeId)
      ?.data.spec.inputs.find((port) => port.name === portName)?.title ??
    undefined;
  for (const node of nodes) {
    const instance = nodeInstanceStates[node.id];
    const isProvider = isServiceProviderNode(node.data.spec);
    const areaStep = isSelectArea(node.data.spec);
    const status = cellNodeStatus(
      areaStep ? (pictures.get(node.id) ?? node) : node,
      instance,
      node.id === updatingNodeId,
    );
    const engines =
      status.status === "error"
        ? (canvasEdges ?? []).flatMap((edge) => {
            const source = nodeById.get(edge.source);
            return edge.target === node.id &&
              source &&
              isServiceProviderNode(source.data.spec)
              ? [{ id: source.id, title: source.data.spec.title }]
              : [];
          })
        : [];
    const input = areaStep
      ? areaStepInput(node.id, nodeById, document, nodeInstanceStates, pictures)
      : null;
    const item =
      input?.kind === "scan"
        ? libraryItemsByArtifactId?.get(input.ref.artifact_id)
        : undefined;
    nodeRunState[node.id] = {
      ...status,
      ...(input
        ? {
            area: {
              workspaceId: workspaceId ?? "",
              input,
              scanTitle: item
                ? libraryFileDisplayName(item)
                : inputTitleOf(node.id, "tiff"),
            },
          }
        : {}),
      runDisabled: !canRun || !workflowNodeIsSupported(node.data) || isProvider,
      ...(!canRun && runDisabledReason ? { runDisabledReason } : {}),
      appendix: buildAppendixSpec({
        node,
        status: status.status,
        instance,
        registry,
        workspaceId,
        failureContext: { titleOf, inputTitleOf, engines },
        corrected: correctedOf(node.id),
      }),
    };
  }

  let cardOutputValues:
    | Map<
        string,
        { artifactTypeId: string; schemaVersion: number; shape: "one" | "many" }
      >
    | undefined;
  let cardImages: Map<string, CellCardImages> | undefined;
  let cardMetadata: Map<string, CellCardMetadata> | undefined;
  let cardArtifacts: Map<string, ArtifactRef> | undefined;
  let cardTiffTexts:
    Map<string, NonNullable<ArtifactCardSurfaceData["tiffText"]>> | undefined;
  if (artifactCardNodes) {
    cardOutputValues = new Map();
    cardImages = new Map();
    cardMetadata = new Map();
    cardArtifacts = new Map();
    cardTiffTexts = new Map();
    const nodesById = new Map(nodes.map((node) => [node.id, node]));
    // A text card keeps its scan view while it waits for a result, so every
    // waiting one gets a surface.
    const rememberWaitingTiffText = (cardId: string) => {
      if (!workspaceId || !artifactCardEdges) {
        return;
      }
      const feed = artifactCardEdges.find((edge) => edge.target === cardId);
      const producer = feed ? nodesById.get(feed.source) : undefined;
      const port = producer?.data.spec.outputs.find(
        (item) => item.name === feed?.data?.sourcePortName,
      );
      const key = port ? portArtifactType(port) : null;
      if (
        !key ||
        !isTiffTextRef(
          {
            artifact_id: "",
            artifact_type: key.id,
            schema_version: key.schema_version,
          },
          registry,
        )
      ) {
        return;
      }
      const recognized = key.id === "ocr.tiff_recognized_text";
      const regions =
        recognized && producer
          ? singleInputRef(
              "regions",
              producer.id,
              nodesById,
              document,
              "retained",
            )
          : null;
      const producerState = waitingProducerState(producer?.data.execution);
      cardTiffTexts?.set(cardId, {
        url: null,
        recognized,
        ...(producerState ? { producerState } : {}),
        ...(regions?.artifact_type === "ocr.tiff_text_regions"
          ? {
              inputRegionsUrl: artifactInlineContentUrl(
                workspaceId,
                regions.artifact_id,
              ),
            }
          : {}),
      });
    };
    for (const card of artifactCardNodes) {
      // The placed artifact, or the one a following card shows from its run.
      const sourceEdge = artifactCardEdges?.find((e) => e.target === card.id);
      const producer = sourceEdge && nodeById.get(sourceEdge.source);
      const areaOutput =
        producer &&
        sourceEdge?.data?.sourcePortName === "window" &&
        isSelectArea(producer.data.spec);
      const outOfDate =
        areaOutput &&
        (pictures.get(producer.id) !== producer ||
          nodeInstanceStates[producer.id]?.state === "stale");
      const value = artifactCardConnectionValue(
        card,
        artifactCardEdges ?? [],
        areaOutput ? pictureNodes : nodes,
      );
      const refs = cardArtifactRefs(value);
      if (!value || refs.length === 0) {
        rememberWaitingTiffText(card.id);
        continue;
      }
      cardOutputValues.set(card.id, {
        artifactTypeId: value.artifact_type,
        schemaVersion: value.schema_version,
        shape: "item_refs" in value ? "many" : "one",
      });
      if (workspaceId) {
        cardImages.set(
          card.id,
          cardImagesFor(
            refs,
            workspaceId,
            registry,
            imageNaturalSizes,
            pdfPageInfos,
          ),
        );
        const lead = refs[0];
        if (lead) {
          cardArtifacts.set(card.id, lead);
          if (isTiffTextRef(lead, registry)) {
            const feed = artifactCardEdges?.find(
              (edge) => edge.target === card.id,
            );
            const port = feed?.data?.sourcePortName;
            cardTiffTexts.set(card.id, {
              ...(feed &&
              port &&
              lead.artifact_type === "ocr.tiff_recognized_text"
                ? {
                    origin: {
                      nodeId: feed.source,
                      port,
                      fingerprint:
                        nodeInstanceStates[feed.source]
                          ?.last_result_fingerprint,
                    },
                  }
                : {}),
              url: artifactInlineContentUrl(workspaceId, lead.artifact_id),
              recognized: lead.artifact_type === "ocr.tiff_recognized_text",
            });
          }
        }
      }
      // A sequence has no one file name; its card says its count instead,
      // and its spread names every item.
      if (refs.length > 1) {
        cardMetadata.set(card.id, {
          stackItems: refs.map((ref, index) => {
            const item = libraryItemsByArtifactId?.get(ref.artifact_id);
            const byteSizeLabel = item
              ? formatLibraryByteSize(item.artifact.byte_size)
              : null;
            return {
              artifactId: ref.artifact_id,
              artifact: ref,
              imageUrl: workspaceId
                ? stackImageUrl(ref, workspaceId, registry)
                : null,
              thumbnailUrl: workspaceId
                ? thumbnailUrlFor(ref, workspaceId, registry, 512)
                : null,
              label: item ? libraryFileDisplayName(item) : `#${index + 1}`,
              ...(byteSizeLabel ? { byteSizeLabel } : {}),
            };
          }),
        });
        continue;
      }
      const lead = refs[0];
      const libraryItem = lead
        ? libraryItemsByArtifactId?.get(lead.artifact_id)
        : undefined;
      const pdfInfo =
        workspaceId && lead && isPdfRef(lead, registry)
          ? pdfPageInfos?.get(lead.artifact_id)
          : undefined;
      const pdfPages =
        workspaceId &&
        lead &&
        pdfInfo?.status === "ready" &&
        pdfInfo.pageCount > 1
          ? Array.from({ length: pdfInfo.pageCount }, (_, index) => ({
              artifactId: `${lead.artifact_id}:page-${index}`,
              imageUrl: pdfPageUrl(
                pdfPath(workspaceId, lead.artifact_id),
                index,
              ),
              label: `Page ${index + 1}`,
            }))
          : undefined;
      const pdfError =
        lead && pdfInfo?.status === "error"
          ? {
              message: pdfInfo.message,
              ...(onRetryPdfInfo
                ? { onRetry: () => onRetryPdfInfo(lead.artifact_id) }
                : {}),
            }
          : undefined;
      if (libraryItem || pdfPages || pdfError || outOfDate) {
        cardMetadata.set(card.id, {
          outOfDate,
          ...(libraryItem
            ? {
                filename: libraryFileDisplayName(libraryItem),
                byteSizeLabel: formatLibraryByteSize(
                  libraryItem.artifact.byte_size,
                ),
                inLibrary: true,
                exportFormats: libraryItem.artifact.download_formats,
              }
            : {}),
          ...(pdfPages ? { stackItems: pdfPages } : {}),
          ...(pdfError ? { previewError: pdfError } : {}),
        });
      }
    }
  }

  const originsById = new Map(
    document.origins.map((origin) => [origin.id, origin]),
  );
  const typeTitles = libraryTypeTitles(registry.artifact_types);
  const originLinks: CellOriginLink[] | undefined = artifactOriginEdges
    ? artifactOriginEdges.flatMap((edge): CellOriginLink[] => {
        if (!edge.targetPort) return [];
        const origin = originsById.get(edge.data.originId);
        let direct: CellOriginLink["direct"];
        if (edge.data.direct && origin) {
          const value = origin.value;
          const typeLabel = formatArtifactTypeLabel(
            { id: value.artifact_type, schema_version: value.schema_version },
            registry.artifact_types,
          );
          const names = edge.data.direct.map((ref) => {
            const item = libraryItemsByArtifactId?.get(ref.artifact_id);
            const name = item
              ? libraryFileDisplayName(item, typeTitles)
              : sourceNamesByArtifactId?.get(ref.artifact_id);
            return name || `${typeLabel} · ${ref.artifact_id.slice(0, 8)}`;
          });
          direct = {
            names,
            typeLabel,
            artifactTypeId: value.artifact_type,
            schemaVersion: value.schema_version,
            sequence: "item_refs" in value,
          };
        }
        return [
          {
            id: edge.id,
            originId: edge.data.originId,
            direct,
            sourceCardId: edge.source,
            targetCardId: edge.target,
            targetPortId: targetPortId(edge.targetPort, edge.targetPlug),
            collectionMode:
              semantics?.origins.get(edge.data.originId)?.collectionMode ??
              edge.data.collectionMode ??
              "direct",
            conversionCount: origin?.conversion_path.length ?? 0,
          },
        ];
      })
    : undefined;

  let pipeMetadataById: Map<string, CellPipeMetadata> | undefined;
  if (canvasEdges || artifactCardEdges) {
    pipeMetadataById = new Map();
    for (const edge of canvasEdges ?? []) {
      const projection = edge.data?.projection;
      const activeProjectionTitle = projection
        ? edge.data?.routeOptions?.find(
            (route) =>
              route.projection?.path.length === projection.path.length &&
              route.projection?.path.every(
                (segment, index) => segment === projection.path[index],
              ),
          )?.projectionTitle
        : undefined;
      const projectionLabel = projection
        ? (activeProjectionTitle ?? projection.path.join("."))
        : null;
      const conversionLabel = edge.data?.conversionTitles?.length
        ? edge.data.conversionTitles.join(" → ")
        : edge.data?.conversionPath?.length
          ? `${edge.data.conversionPath.length} conv`
          : null;
      pipeMetadataById.set(edge.id, {
        projectionLabel,
        conversionLabel,
        sourcePortLabel: edge.sourcePort,
        incompatible: Boolean(edge.data?.compatibilityIssues?.length),
      });
    }
    const cardState = {
      nodes: artifactCardNodes ?? [],
      edges: artifactCardEdges ?? [],
    };
    for (const edge of artifactCardEdges ?? []) {
      const projection = edge.data?.projection;
      const effect = classifyCardEdgeRemoval(
        edge,
        document,
        cardState,
        artifactOriginEdges ?? [],
        nodes,
      );
      pipeMetadataById.set(edge.id, {
        projectionLabel: projection
          ? (edge.data?.projectionTitle ?? projection.path.join("."))
          : null,
        conversionLabel: null,
        sourcePortLabel: edge.data?.sourcePortName,
        removeLabel: cardRemoveActionFor(effect).label,
      });
    }
  }

  const fingerprintsByNodeId: Record<string, string | null> = {};
  for (const [nodeId, instance] of Object.entries(nodeInstanceStates)) {
    fingerprintsByNodeId[nodeId] = instance.last_result_fingerprint ?? null;
  }
  const cardTitlesById: Record<string, string | undefined> = {};
  for (const card of artifactCardNodes ?? []) {
    const title = card.data.title?.trim();
    if (title) cardTitlesById[card.id] = title;
  }

  const scene = cellGraphFromAuthoredDocument(document, registry, {
    semantics: semantics ?? undefined,
    nodeRunState,
    collapsedAppendices,
    configSections,
    secrets,
    engineSettingsHref,
    originLinks,
    cardOutputValues,
    pipeMetadataById,
    cardImages,
    cardMetadata,
    workspaceId: workspaceId ?? undefined,
    cardArtifacts,
    cardTiffTexts,
    fingerprintsByNodeId,
    cardTitlesById,
    tableColumnScope,
    onOperatorConfigChange,
  });
  return liveRun
    ? applyLiveRun(document, scene, nodeInstanceStates, liveRun)
    : scene;
}

export function cellRemotePeersFromParticipants(
  participants: readonly PresenceParticipant[],
  localSessionId: string | null,
): CellRemotePeerState[] {
  const localActorId = participants.find(
    (peer) => peer.project_room_session_id === localSessionId,
  )?.actor.actor_id;
  return participants
    .filter((peer) => peer.project_room_session_id !== localSessionId)
    .map((peer) => ({
      actorId: peer.actor.actor_id,
      sessionId: peer.project_room_session_id,
      displayName: isAgentParticipant(peer)
        ? presenceLabel({
            kind: "agent",
            name: peer.actor.display_name,
            own: peer.actor.actor_id === localActorId,
          })
        : peer.actor.display_name,
      color: actorColor(peer.actor.color),
      cursor: peer.cursor,
      activity: peer.activity ?? "idle",
      selectedCardIds: peer.selected_node_ids,
      focusedCardIds: participantFocusNodeIds(peer),
      agent: isAgentParticipant(peer),
      draggingCards: Object.fromEntries(
        peer.transient_node_positions.map((position) => [
          position.node_id,
          cellOriginFromWorld(position),
        ]),
      ),
    }));
}

export type CellResolvedConnection =
  | {
      readonly kind: "python-input";
      readonly target: string;
      readonly source: string;
      readonly sourcePort: string | null;
    }
  | ({ readonly kind: "workflow" } & GraphConnection)
  | ({ readonly kind: "artifact-card" } & ArtifactCardConnection)
  | {
      readonly kind: "card-feed";
      readonly sourceNodeId: string;
      readonly sourcePort: string;
      readonly targetCardId: string;
    };

export function resolveCellPortEndpoint(
  node: WorkflowNode,
  portId: string,
  direction: "input" | "output",
) {
  const ports =
    direction === "input"
      ? bindableInputPorts(node.data.spec)
      : node.data.spec.outputs;
  const { portName, plugId } =
    direction === "input"
      ? targetPortParts(portId)
      : { portName: portId, plugId: undefined };
  const port = ports.find((candidate) => candidate.name === portName);
  if (!port || port.direction !== direction) return null;
  if (
    plugId !== undefined &&
    (!port.instance_plugs ||
      !node.data.inputPlugs.some(
        (plug) => plug.portName === portName && plug.id === plugId,
      ))
  )
    return null;
  const meta = portMetaForPort(
    port,
    direction === "input" ? port.shape : effectivePortShape(node.data, port),
    plugId,
    node.data.artifactTypeBindings,
  );
  return { port, portName, plugId, meta };
}

export function cellConnectionToWorkbenchConnection(
  nodes: readonly WorkflowNode[],
  cards: readonly ArtifactCardCanvasState["nodes"][number][],
  {
    sourceCardId,
    sourcePortId,
    targetCardId,
    targetPortId,
  }: CellConnectionEnds,
): CellResolvedConnection | null {
  const sourceNode = nodes.find((node) => node.id === sourceCardId);
  const targetNode = nodes.find((node) => node.id === targetCardId);
  const sourceEndpoint = sourceNode
    ? resolveCellPortEndpoint(sourceNode, sourcePortId, "output")
    : null;
  if (
    targetPortId === ADD_PYTHON_INPUT &&
    targetNode?.data.spec.operator_id === PYTHON_OPERATOR
  ) {
    const fromCard =
      !sourceNode &&
      sourcePortId === ARTIFACT_CARD_OUTPUT_HANDLE &&
      cards.some((card) => card.id === sourceCardId);
    if (!sourceEndpoint && !fromCard) return null;
    return {
      kind: "python-input",
      target: targetCardId,
      source: sourceCardId,
      sourcePort: sourceEndpoint?.portName ?? null,
    };
  }
  const targetEndpoint = targetNode
    ? resolveCellPortEndpoint(targetNode, targetPortId, "input")
    : null;

  if (sourceEndpoint && targetEndpoint) {
    return {
      kind: "workflow",
      source: sourceCardId,
      sourcePort: sourceEndpoint.portName,
      target: targetCardId,
      targetPort: targetEndpoint.portName,
      targetPlug: targetEndpoint.plugId ?? null,
    };
  }
  if (
    !sourceNode &&
    sourcePortId === ARTIFACT_CARD_OUTPUT_HANDLE &&
    cards.some((card) => card.id === sourceCardId) &&
    targetEndpoint
  ) {
    return {
      kind: "artifact-card",
      sourceCardId,
      targetNodeId: targetCardId,
      targetPort: targetEndpoint.portName,
      targetPlug: targetEndpoint.plugId ?? null,
    };
  }
  if (
    sourceEndpoint &&
    !targetNode &&
    targetPortId === CARD_INPUT_HANDLE_ID &&
    cards.some((card) => card.id === targetCardId)
  ) {
    return {
      kind: "card-feed",
      sourceNodeId: sourceCardId,
      sourcePort: sourceEndpoint.portName,
      targetCardId,
    };
  }
  return null;
}

/** What the held scene ids stand for: steps, cards, notes and Graph frames. */
export function partitionCellSelection(
  { cardIds, pipeIds }: CellSelectionSnapshot,
  document: AuthoredGraphDocument,
): CanvasSelection {
  const held = (items: readonly { readonly id: string }[]) =>
    items.filter(({ id }) => cardIds.has(id)).map(({ id }) => id);
  return {
    nodeIds: held(document.nodes),
    cardIds: held(document.cards),
    noteIds: held(document.notes),
    graphIds: [...cardIds].flatMap((id) => graphIdOfFrameCard(id) ?? []),
    edgeIds: [...pipeIds],
  };
}

/**
 * What removing one output-preview feed (`Step output -> artifact card`) does
 * to the card it fed. The card is presentation, so the answer decides between
 * three honest outcomes: keep the picture the person was looking at, take away
 * a card that had nothing to show, or leave the card to the wiring below it.
 */
export type CardEdgeUnlinkEffect =
  | {
      readonly kind: "freeze-snapshot";
      readonly cardId: string;
      readonly artifactRef: ArtifactCardValue;
    }
  | { readonly kind: "remove-empty-preview"; readonly cardId: string }
  | { readonly kind: "unlink-only"; readonly cardId: string };

/**
 * The tooltip and inspector copy for removing one card
 * feed edge, matching the exact effect `classifyCardEdgeRemoval` predicts.
 */
export function cardRemoveActionFor(
  effect: CardEdgeUnlinkEffect,
): CellCardPipeRemoveAction {
  switch (effect.kind) {
    case "freeze-snapshot":
      return {
        label: "Unlink (keep snapshot)",
        hint: "Keeps the current output as a Project snapshot on the canvas (not saved to Library).",
        destructive: false,
      };
    case "remove-empty-preview":
      return {
        label: "Remove empty preview",
        hint: "No output yet — removes this empty preview card.",
        destructive: true,
      };
    case "unlink-only":
      return {
        label: "Unlink preview",
        hint: "Disconnects this output link while keeping the card.",
        destructive: false,
      };
  }
}

/**
 * The effect of cutting one preview feed, read from the same canonical resolver
 * the card paints with, so the frozen snapshot is exactly what was on screen.
 *
 * A card that shows something keeps it; a card that already carries one is never
 * overwritten; a card the graph still reads from stays; only a card left with
 * nothing to show and nothing downstream goes with its link.
 */
export function classifyCardEdgeRemoval(
  edge: ArtifactCardEdge,
  document: AuthoredGraphDocument,
  cardLayer: {
    readonly nodes: readonly ArtifactCardNode[];
    readonly edges: readonly ArtifactCardEdge[];
  },
  artifactOriginEdges: readonly Pick<
    ArtifactOriginEdge,
    "id" | "source" | "target" | "data"
  >[],
  nodes: readonly CanvasWorkflowNode[],
  options?: {
    readonly removedCardIds?: ReadonlySet<string>;
    readonly removedPipeIds?: ReadonlySet<string>;
  },
): CardEdgeUnlinkEffect {
  const card = cardLayer.nodes.find((node) => node.id === edge.target);
  if (!card) return { kind: "unlink-only", cardId: edge.target };

  const resolved = artifactCardConnectionValue(card, cardLayer.edges, nodes);
  if (resolved && cardArtifactRefs(resolved).length > 0) {
    return {
      kind: "freeze-snapshot",
      cardId: card.id,
      artifactRef: resolved,
    };
  }
  // A card that already holds its own artifacts keeps them: unlinking the live
  // feed falls back to what it carried, it never discards it.
  if (cardArtifactRefs(card.data.artifactRef).length > 0) {
    return { kind: "unlink-only", cardId: card.id };
  }
  // Anything still reading from the card needs it to stay where it is.
  const hasDownstreamOrigin = artifactOriginEdges.some(
    (originEdge) =>
      originEdge.source === card.id &&
      !options?.removedPipeIds?.has(originEdge.id) &&
      !options?.removedCardIds?.has(originEdge.target),
  );
  if (hasDownstreamOrigin) return { kind: "unlink-only", cardId: card.id };
  for (const origin of document.origins) {
    if (options?.removedCardIds?.has(origin.to_node)) continue;
    if (origin.source_card_ids?.includes(card.id) ?? false) {
      return { kind: "unlink-only", cardId: card.id };
    }
  }
  return { kind: "remove-empty-preview", cardId: card.id };
}

/** A card whose shown output the removal froze onto `data.artifactRef`. */
export interface FrozenCard {
  readonly id: string;
  readonly artifactRef: ArtifactCardValue;
}

/**
 * The one batch a delete of these scene ids and pipes writes, in the order it
 * has to apply: what a card showed is kept first, then the values it passed on
 * are dropped, and only then the things themselves go. The room forgets which
 * card a value came from once that card is gone.
 *
 * A held frame leaves on its own and its members stay (`dissolve_graph`), last,
 * so that a call removed in the same batch does not hold it back.
 */
export function partitionCellRemovals(
  cardIds: readonly string[],
  pipeIds: readonly string[],
  document: AuthoredGraphDocument,
  cardLayer: ArtifactCardCanvasState,
  artifactOriginEdges: readonly Pick<
    ArtifactOriginEdge,
    "id" | "source" | "target" | "data"
  >[] = [],
  nodes: readonly CanvasWorkflowNode[] = [],
) {
  const removed = new Set(cardIds);
  const pipes = new Set(pipeIds);

  // An unlink of a preview feed is not a deletion of the card, but it does end
  // what the card was showing, so each cut feed decides the card's fate.
  const frozenCards: FrozenCard[] = [];
  const unlinkedCardIds: string[] = [];
  const removedEmptyPreviewCardIds: string[] = [];
  for (const edge of cardLayer.edges) {
    if (!pipes.has(edge.id) || removed.has(edge.target)) continue;
    const effect = classifyCardEdgeRemoval(
      edge,
      document,
      cardLayer,
      artifactOriginEdges,
      nodes,
      { removedCardIds: removed, removedPipeIds: pipes },
    );
    if (effect.kind === "freeze-snapshot")
      frozenCards.push({ id: effect.cardId, artifactRef: effect.artifactRef });
    else if (effect.kind === "remove-empty-preview")
      removedEmptyPreviewCardIds.push(effect.cardId);
    else unlinkedCardIds.push(effect.cardId);
  }
  const removedSceneIds = [...cardIds, ...removedEmptyPreviewCardIds];
  const removedCards = cardLayer.nodes.filter(({ id }) =>
    removedSceneIds.includes(id),
  );
  const removedCardIds = removedCards.map(({ id }) => id);

  const cutSlots = new Map<string, Set<number>>();
  const cutSources = new Map<string, Set<string>>();
  for (const edge of artifactOriginEdges) {
    if (!pipes.has(edge.id) && !removed.has(edge.source)) continue;
    if (edge.data.referenceIndexes) {
      const slots = cutSlots.get(edge.data.originId) ?? new Set<number>();
      for (const index of edge.data.referenceIndexes) slots.add(index);
      cutSlots.set(edge.data.originId, slots);
      continue;
    }
    const sources = cutSources.get(edge.data.originId) ?? new Set<string>();
    cutSources.set(edge.data.originId, sources.add(edge.source));
  }
  const originCommands = document.origins.flatMap((origin) => {
    // A value goes with the step it was held for.
    if (removed.has(origin.to_node)) return [];
    const sources = new Set(cutSources.get(origin.id));
    // A card is the only visible handle on the values it passed in.
    for (const card of removedCards) {
      if (originBelongsToCard(origin, card.id, card.data.artifactRef))
        sources.add(card.id);
    }
    const slots = cutSlots.get(origin.id);
    if (slots) {
      origin.source_card_ids?.forEach((owner, index) => {
        if (owner && sources.has(owner)) slots.add(index);
      });
      return removeOriginSlots(origin, slots);
    }
    return sources.size ? changeOriginCardReferences(origin, sources) : [];
  });

  const graphCommands: GraphCommand[] = [
    ...frozenCards.map(({ id, artifactRef }): GraphCommand => ({
      kind: "update_card",
      card_id: id,
      update: { source: { kind: "artifact", artifact_ref: artifactRef } },
    })),
    ...unlinkedCardIds.map((id): GraphCommand => ({
      kind: "update_card",
      card_id: id,
      update: { source: null },
    })),
    ...originCommands,
    ...graphCommandsFromCellDeleteForDocument(
      document,
      removedSceneIds,
      pipeIds,
    ),
  ];
  for (const { id } of document.graphs) {
    if (removed.has(frameCardId(id)))
      graphCommands.push({ kind: "dissolve_graph", graph_id: id });
  }
  return {
    graphCommands,
    removedCardIds,
    frozenCards,
    removedEmptyPreviewCardIds,
  };
}

export { DEFAULT_CELL_CLEANUP_PARAMS } from "../cell-canvas/cleanup/contract";
