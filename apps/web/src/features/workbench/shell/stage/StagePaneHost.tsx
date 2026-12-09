"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown } from "lucide-react";

import { Button } from "@/components/ui/button";
import type {
  ArtifactPreviewKind,
  ArtifactRef,
  ArtifactTypeSpec,
  SavedGraphOrigin,
} from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { WorkflowEdge, WorkflowNode } from "../../authoring/types";
import { cardArtifactRefs } from "../../artifacts/artifact-card";
import type {
  ArtifactViewerEdge,
  ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import { defaultPresentationRegistry } from "../../artifacts/presentation/registry";
import { PaneShell } from "../../artifacts/presentation/PaneShell";
import { paneWindowControls } from "../../artifacts/presentation/pane-window-controls";
import { usePaneChrome } from "../../artifacts/presentation/pane-chrome-context";
import type { PaneChromeSlots } from "../../artifacts/presentation/chrome-types";
import {
  useInstanceOutputs,
  type StoredOutput,
} from "../../artifacts/use-graph-outputs";
import type { CellCardSurfaceData } from "../../cell-canvas/cell-contracts";
import type { RoomInstanceState } from "../../collaboration/protocol";
import { readFailureCopy } from "../run/read-failure";
import { outputItems } from "../review/review-pairing";
import { previewKindOfType } from "../review/reviewable";
import { useOutputHistory } from "../review/use-output-history";

import {
  NodeConfigPane,
  type NodeConfigInputSource,
  type NodeConfigOutputState,
} from "./NodeConfigPane";
import {
  PaneRunStatusControl,
  type PaneRunProgress,
  type PaneRunState,
} from "./PaneRunStatusControl";
import { PaneSourcePicker, type PaneSourceOption } from "./PaneSourcePicker";
import type { SplitPaneRenderMeta } from "./SplitTreeRenderer";
import { complementaryPaneSource } from "./stage-sources";
import type { PaneSource, SplitAxis, StagePane } from "./stage-types";

const s = stylex.create({
  title: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  notice: {
    display: "grid",
    placeItems: "center",
    height: "100%",
    margin: 0,
    padding: tokens.space4,
    textAlign: "center",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  failure: {
    minWidth: 0,
  },
});

/** Latest or historic output the host should draw instead of reading it. */
export function stageOutputKey(
  nodeId: string,
  port: string,
  historyId?: string | null,
): string {
  return `${nodeId}\0${port}\0${historyId ?? ""}`;
}

export interface StagePaneData {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly graphId: string | null;
  readonly refreshToken: number;
  readonly artifactTypes: readonly ArtifactTypeSpec[];
  readonly registry: {
    readonly artifact_types: readonly ArtifactTypeSpec[];
  } | null;
  readonly viewers: readonly ArtifactViewerNode[];
  readonly viewerEdges: readonly ArtifactViewerEdge[];
  readonly nodes: readonly WorkflowNode[];
  readonly edges: readonly WorkflowEdge[];
  readonly origins: readonly SavedGraphOrigin[];
  readonly instanceStates: Readonly<Record<string, RoomInstanceState>>;
  readonly surfaces: Readonly<Record<string, CellCardSurfaceData>>;
  readonly canEdit: boolean;
  readonly canStartRun: boolean;
  readonly onConfigChange: (
    nodeId: string,
    field: string,
    value: unknown,
  ) => void;
  readonly onRunNode: (nodeId: string) => void;
  readonly onCancelRun: (nodeId: string) => void;
  readonly onShowOnCanvas: (nodeId: string) => void;
  /** Split `paneId` to the right, showing `source`. */
  readonly onSplitBeside: (paneId: string, source: PaneSource) => void;
  readonly onPickServiceEngine?: (nodeId: string, portName: string) => void;
  /**
   * When set, an output pane draws this artifact and skips the instance read.
   * A missing key still reads the stored output.
   */
  readonly outputOverride?: Readonly<Record<string, ArtifactRef | null>>;
  readonly progressFor?: (nodeId: string) => PaneRunProgress | null;
}

const StagePaneDataContext = React.createContext<StagePaneData | null>(null);

export function StagePaneProvider({
  value,
  children,
}: {
  readonly value: StagePaneData;
  readonly children: React.ReactNode;
}) {
  return (
    <StagePaneDataContext.Provider value={value}>
      {children}
    </StagePaneDataContext.Provider>
  );
}

function useStagePaneData(): StagePaneData {
  const value = React.useContext(StagePaneDataContext);
  if (!value) {
    throw new Error("StagePaneHost must render inside StagePaneProvider");
  }
  return value;
}

export interface StagePaneHostProps {
  readonly pane: StagePane;
  readonly meta: SplitPaneRenderMeta;
  readonly options: readonly PaneSourceOption[];
  readonly openSources: readonly PaneSource[];
  readonly onSplit: (
    paneId: string,
    axis: SplitAxis,
    source: PaneSource,
  ) => void;
  readonly onClosePane: (paneId: string) => void;
  readonly onToggleMaximize: (paneId: string) => void;
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
  /**
   * Review's source and output panes already own a `PaneShell`. The bridge
   * draws them here and receives the same window controls every other pane has.
   */
  readonly renderReviewSlot?: (
    pane: StagePane,
    meta: SplitPaneRenderMeta,
    windowControls: React.ReactNode,
  ) => React.ReactNode;
}

/** Where a node's run stands, in the words the pane header uses. */
export function paneRunState(
  instance: RoomInstanceState | undefined,
  fallback?: string,
): PaneRunState {
  switch (instance?.state ?? fallback) {
    case "running":
    case "cancelling":
      return "running";
    case "queued":
      return "queued";
    case "failed":
      return "failed";
    case "succeeded":
    case "fresh":
      return "fresh";
    case "stale":
      return instance && instance.last_result_fingerprint === null
        ? "idle"
        : "stale";
    default:
      return "idle";
  }
}

function failureSentence(
  instance: RoomInstanceState | undefined,
  step: string,
): string | null {
  if (!instance || instance.state !== "failed") return null;
  return readFailureCopy(
    {
      code: instance.error_code,
      detail: instance.error_detail,
      message: instance.error,
    },
    { step, nodeId: instance.node_id },
  ).sentence;
}

function titleFor(pane: StagePane, data: StagePaneData): string {
  const source = pane.source;
  switch (source.kind) {
    case "card": {
      const viewer = data.viewers.find((item) => item.id === source.cardId);
      const titled = viewer?.data.title?.trim();
      if (titled) return titled;
      const feed = data.viewerEdges.find(
        (edge) => edge.target === source.cardId,
      );
      const portName = feed?.data?.sourcePortName;
      const node = feed
        ? data.nodes.find((item) => item.id === feed.source)
        : undefined;
      const port = node?.data.spec.outputs.find(
        (item) => item.name === portName,
      );
      if (port?.title?.trim()) return port.title;
      if (node) return node.data.spec.title;
      return "Card";
    }
    case "output": {
      const node = data.nodes.find((item) => item.id === source.nodeId);
      const port = node?.data.spec.outputs.find(
        (item) => item.name === source.port,
      );
      const portTitle = port?.title?.trim() || source.port;
      return node ? `${node.data.spec.title} · ${portTitle}` : portTitle;
    }
    case "artifact":
      return source.title?.trim() || "Artifact";
    case "node": {
      const node = data.nodes.find((item) => item.id === source.nodeId);
      return node?.data.spec.title ?? "Step";
    }
    case "decision-queue":
      return "Decisions";
    case "review-slot":
      return source.role === "output" ? "Output" : "Source";
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

function PaneNotice({ children }: { readonly children: React.ReactNode }) {
  return (
    <p data-pane-notice="" {...stylex.props(s.notice)}>
      {children}
    </p>
  );
}

function Presented({
  workspaceId,
  artifact,
  previewKind,
  title,
  mode,
  canEdit,
  active,
}: {
  readonly workspaceId: string;
  readonly artifact: ArtifactRef;
  readonly previewKind: ArtifactPreviewKind | null;
  readonly title: string;
  readonly mode?: string | null;
  readonly canEdit: boolean;
  readonly active: boolean;
}) {
  const entry = defaultPresentationRegistry.resolve({ artifact, previewKind });
  const Renderer = entry.PaneRenderer;
  return (
    <Renderer
      workspaceId={workspaceId}
      artifact={artifact}
      previewKind={previewKind ?? "file"}
      title={title}
      mode={mode}
      canEdit={canEdit}
      editing={false}
      active={active}
    />
  );
}

function CardBody({ cardId, active }: { cardId: string; active: boolean }) {
  const data = useStagePaneData();
  const viewer = data.viewers.find((item) => item.id === cardId);
  if (!viewer)
    return <PaneNotice>This card is no longer on the canvas.</PaneNotice>;
  const artifact = cardArtifactRefs(viewer.data.artifactRef)[0] ?? null;
  if (!artifact) return <PaneNotice>This card is empty.</PaneNotice>;
  const previewKind = previewKindOfType(
    { id: artifact.artifact_type, schema_version: artifact.schema_version },
    data.artifactTypes,
  );
  return (
    <Presented
      workspaceId={data.workspaceId}
      artifact={artifact}
      previewKind={previewKind}
      title={viewer.data.title?.trim() || "Card"}
      mode={viewer.data.mode}
      canEdit={data.canEdit}
      active={active}
    />
  );
}

function ArtifactBody({
  artifact,
  title,
  mode,
  active,
}: {
  readonly artifact: ArtifactRef;
  readonly title?: string;
  readonly mode?: string | null;
  readonly active: boolean;
}) {
  const data = useStagePaneData();
  const previewKind = previewKindOfType(
    { id: artifact.artifact_type, schema_version: artifact.schema_version },
    data.artifactTypes,
  );
  return (
    <Presented
      workspaceId={data.workspaceId}
      artifact={artifact}
      previewKind={previewKind}
      title={title?.trim() || "Artifact"}
      mode={mode}
      canEdit={data.canEdit}
      active={active}
    />
  );
}

function runProgress(
  data: StagePaneData,
  nodeId: string,
): PaneRunProgress | null {
  const surface = data.surfaces[nodeId];
  if (surface?.kind === "operator" && surface.progress) {
    return {
      current: surface.progress.current,
      total: surface.progress.total,
      latestMessage: surface.progress.latestMessage,
    };
  }
  return data.progressFor?.(nodeId) ?? null;
}

function OutputChrome({
  runState,
  progress,
  canStartRun,
  canCancelRun,
  onRun,
  onCancel,
  failure,
}: {
  readonly runState: PaneRunState;
  readonly progress: PaneRunProgress | null;
  readonly canStartRun: boolean;
  readonly canCancelRun: boolean;
  readonly onRun?: () => void;
  readonly onCancel?: () => void;
  readonly failure: string | null;
}) {
  const slots = React.useMemo<PaneChromeSlots>(
    () => ({
      headerTools:
        runState === "fresh" || runState === "idle" ? undefined : (
          <PaneRunStatusControl
            state={runState}
            progress={progress}
            canStartRun={canStartRun}
            canCancelRun={canCancelRun}
            onRunNode={onRun}
            onCancelRun={onCancel}
          />
        ),
      subHeader: failure ? (
        <span data-pane-failure="" {...stylex.props(s.failure)}>
          {failure}
        </span>
      ) : undefined,
    }),
    [canCancelRun, canStartRun, failure, onCancel, onRun, progress, runState],
  );
  usePaneChrome(slots);
  return null;
}

function storedArtifact(stored: StoredOutput | undefined): ArtifactRef | null {
  if (!stored) return null;
  if (stored.single) return stored.single;
  return outputItems(stored.value)[0] ?? null;
}

function OutputBody({
  nodeId,
  port,
  historyId,
  active,
}: {
  readonly nodeId: string;
  readonly port: string;
  readonly historyId?: string | null;
  readonly active: boolean;
}) {
  const data = useStagePaneData();
  const instance = data.instanceStates[nodeId];
  const key = stageOutputKey(nodeId, port, historyId);
  const hasOverride = data.outputOverride
    ? Object.prototype.hasOwnProperty.call(data.outputOverride, key)
    : false;
  const fetched = useInstanceOutputs({
    workspaceId: data.workspaceId,
    projectId: hasOverride ? null : data.projectId,
    graphId: data.graphId,
    nodeId,
    resultFingerprint: hasOverride
      ? null
      : (instance?.last_result_fingerprint ?? null),
    refreshToken: data.refreshToken,
  });
  const history = useOutputHistory({
    workspaceId: data.workspaceId,
    projectId: historyId && !hasOverride ? data.projectId : null,
    graphId: data.graphId,
    nodeId: historyId && !hasOverride ? nodeId : null,
    fingerprint: instance?.last_result_fingerprint ?? null,
  });
  const node = data.nodes.find((item) => item.id === nodeId);
  const step = node?.data.spec.title ?? "Step";
  const runState = paneRunState(instance, node?.data.execution.status);
  const failure = failureSentence(instance, step);
  const surface = data.surfaces[nodeId];
  const operator = surface?.kind === "operator" ? surface : null;
  const canCancel = operator
    ? Boolean(operator.canCancel)
    : runState === "running" || runState === "queued";
  const onRun = data.canStartRun ? () => data.onRunNode(nodeId) : undefined;
  const onCancel = operator?.onCancelRun ?? (() => data.onCancelRun(nodeId));

  let artifact: ArtifactRef | null = null;
  let loading = false;
  if (hasOverride) {
    artifact = data.outputOverride?.[key] ?? null;
  } else if (historyId) {
    loading = Boolean(history.isLoading);
    const entry = history.data?.entries.find((item) => item.id === historyId);
    const value = entry?.outputs?.[port];
    artifact = value ? (outputItems(value)[0] ?? null) : null;
  } else {
    loading = fetched.loading;
    artifact = storedArtifact(
      fetched.outputs.find((item) => item.port === port),
    );
  }
  const portTitle =
    node?.data.spec.outputs.find((item) => item.name === port)?.title?.trim() ||
    port;

  return (
    <>
      <OutputChrome
        runState={runState}
        progress={runProgress(data, nodeId)}
        canStartRun={data.canStartRun}
        canCancelRun={canCancel}
        onRun={onRun}
        onCancel={onCancel}
        failure={failure}
      />
      {artifact ? (
        <Presented
          workspaceId={data.workspaceId}
          artifact={artifact}
          previewKind={previewKindOfType(
            {
              id: artifact.artifact_type,
              schema_version: artifact.schema_version,
            },
            data.artifactTypes,
          )}
          title={portTitle}
          active={active}
          canEdit={data.canEdit}
        />
      ) : (
        <PaneNotice>
          {failure ??
            (loading ? "Loading…" : "This step has not made this output yet.")}
        </PaneNotice>
      )}
    </>
  );
}

function inputSourcesFor(
  nodeId: string,
  data: StagePaneData,
): Record<string, NodeConfigInputSource> {
  const sources: Record<string, NodeConfigInputSource> = {};
  for (const edge of data.edges) {
    if (edge.target !== nodeId || sources[edge.targetPort]) continue;
    const from = data.nodes.find((item) => item.id === edge.source);
    sources[edge.targetPort] = {
      kind: "step",
      title: from?.data.spec.title ?? "Step",
    };
  }
  for (const origin of data.origins) {
    if (origin.to_node !== nodeId || sources[origin.to_port]) continue;
    const cardId = origin.source_card_ids?.find(
      (id): id is string => typeof id === "string" && id.length > 0,
    );
    const card = cardId
      ? data.viewers.find((item) => item.id === cardId)
      : undefined;
    sources[origin.to_port] = {
      kind: card ? "card" : "origin",
      title: card?.data.title?.trim() || "Library file",
    };
  }
  return sources;
}

function firstOriginRef(origin: SavedGraphOrigin): ArtifactRef | null {
  const value = origin.value;
  return "item_refs" in value ? (value.item_refs[0] ?? null) : value;
}

function NodeBody({ paneId, nodeId }: { paneId: string; nodeId: string }) {
  const data = useStagePaneData();
  const node = data.nodes.find((item) => item.id === nodeId);
  const instance = data.instanceStates[nodeId];
  const stored = useInstanceOutputs({
    workspaceId: data.workspaceId,
    projectId: data.projectId,
    graphId: data.graphId,
    nodeId,
    resultFingerprint: instance?.last_result_fingerprint ?? null,
    refreshToken: data.refreshToken,
  });
  if (!node) {
    return <PaneNotice>This step is no longer on the canvas.</PaneNotice>;
  }
  const surface = data.surfaces[nodeId];
  const operator = surface?.kind === "operator" ? surface : null;
  const runState = paneRunState(instance, node.data.execution.status);
  const outputStates: Record<string, NodeConfigOutputState> = {};
  for (const port of node.data.spec.outputs) {
    const found = stored.outputs.find((item) => item.port === port.name);
    outputStates[port.name] = {
      available: Boolean(found && found.count > 0),
      summary: found
        ? found.isList
          ? `${found.count} items`
          : (port.title ?? port.name)
        : null,
    };
  }
  const canCancel = operator
    ? Boolean(operator.canCancel)
    : runState === "running" || runState === "queued";
  return (
    <NodeConfigPane
      spec={node.data.spec}
      title={node.data.spec.title}
      registry={data.registry}
      config={node.data.config}
      canEdit={data.canEdit}
      onConfigChange={(field, value) =>
        data.onConfigChange(nodeId, field, value)
      }
      connectedConfigPorts={operator?.connectedInputPorts}
      inputSources={inputSourcesFor(nodeId, data)}
      onOpenInputBeside={(portName) => {
        const edge = data.edges.find(
          (item) => item.target === nodeId && item.targetPort === portName,
        );
        if (edge) {
          data.onSplitBeside(paneId, {
            kind: "output",
            nodeId: edge.source,
            port: edge.sourcePort,
          });
          return;
        }
        const origin = data.origins.find(
          (item) => item.to_node === nodeId && item.to_port === portName,
        );
        const cardId = origin?.source_card_ids?.find(
          (id): id is string => typeof id === "string" && id.length > 0,
        );
        if (cardId) {
          data.onSplitBeside(paneId, { kind: "card", cardId });
          return;
        }
        const ref = origin ? firstOriginRef(origin) : null;
        if (ref) {
          data.onSplitBeside(paneId, {
            kind: "artifact",
            ref,
            title: "Library file",
          });
        }
      }}
      servicePortPrompts={operator?.servicePortPrompts}
      onPickServiceEngine={
        data.onPickServiceEngine
          ? (portName) => data.onPickServiceEngine?.(nodeId, portName)
          : undefined
      }
      vaultCredentials={operator?.secretInputs}
      outputStates={outputStates}
      onOpenOutputBeside={(portName) =>
        data.onSplitBeside(paneId, {
          kind: "output",
          nodeId,
          port: portName,
        })
      }
      runState={runState}
      progress={runProgress(data, nodeId)}
      canStartRun={data.canStartRun}
      canCancelRun={canCancel}
      onRunNode={data.canStartRun ? () => data.onRunNode(nodeId) : undefined}
      onCancelRun={operator?.onCancelRun ?? (() => data.onCancelRun(nodeId))}
      failureMessage={failureSentence(instance, node.data.spec.title)}
      onShowOnCanvas={() => data.onShowOnCanvas(nodeId)}
    />
  );
}

function PaneBody({
  pane,
  active,
}: {
  readonly pane: StagePane;
  readonly active: boolean;
}) {
  const source = pane.source;
  switch (source.kind) {
    case "card":
      return <CardBody cardId={source.cardId} active={active} />;
    case "output":
      return (
        <OutputBody
          nodeId={source.nodeId}
          port={source.port}
          historyId={source.historyId}
          active={active}
        />
      );
    case "artifact":
      return (
        <ArtifactBody
          artifact={source.ref}
          title={source.title}
          mode={pane.mode}
          active={active}
        />
      );
    case "node":
      return <NodeBody paneId={pane.id} nodeId={source.nodeId} />;
    case "decision-queue":
      return (
        <PaneNotice>Decisions open here once that queue is ready.</PaneNotice>
      );
    case "review-slot":
      return null;
    default: {
      const exhaustive: never = source;
      return exhaustive;
    }
  }
}

/**
 * One Stage pane: the source picker as its title, the split and close
 * controls, and the card, output, artifact, step, review slot or decision
 * queue that source names.
 */
export function StagePaneHost({
  pane,
  meta,
  options,
  openSources,
  onSplit,
  onClosePane,
  onToggleMaximize,
  onSetSource,
  renderReviewSlot,
}: StagePaneHostProps) {
  const split = (axis: SplitAxis) =>
    onSplit(
      pane.id,
      axis,
      complementaryPaneSource(pane.source, options, openSources),
    );
  const windowControls = {
    maximized: meta.isMaximized,
    onSplitRight: meta.canSplit ? () => split("row") : undefined,
    onSplitDown: meta.canSplit ? () => split("col") : undefined,
    onToggleMaximize: () => onToggleMaximize(pane.id),
    onClose: () => onClosePane(pane.id),
  };
  if (pane.source.kind === "review-slot") {
    const slotTitle = pane.source.role === "output" ? "Output" : "Source";
    return (
      <>
        {renderReviewSlot?.(pane, meta, paneWindowControls(windowControls)) ?? (
          <PaneShell
            ariaLabel={slotTitle}
            headerLeading={<span {...stylex.props(s.title)}>{slotTitle}</span>}
            active={meta.isActive && meta.paneCount > 1}
            {...windowControls}
          >
            <PaneNotice>This pane follows the open review.</PaneNotice>
          </PaneShell>
        )}
      </>
    );
  }
  return (
    <StageDataPaneHost
      pane={pane}
      meta={meta}
      options={options}
      windowControls={windowControls}
      onSetSource={onSetSource}
    />
  );
}

function StageDataPaneHost({
  pane,
  meta,
  options,
  windowControls,
  onSetSource,
}: {
  readonly pane: StagePane;
  readonly meta: SplitPaneRenderMeta;
  readonly options: readonly PaneSourceOption[];
  readonly windowControls: Parameters<typeof paneWindowControls>[0];
  readonly onSetSource: (paneId: string, source: PaneSource) => void;
}) {
  const data = useStagePaneData();
  const title = titleFor(pane, data);
  return (
    <PaneShell
      ariaLabel={title}
      paneId={pane.id}
      markers={{ "stage-pane": pane.source.kind }}
      active={meta.isActive && meta.paneCount > 1}
      headerLeading={
        <PaneSourcePicker
          trigger={
            <Button variant="ghost" size="xs" aria-label={title}>
              <span {...stylex.props(s.title)}>{title}</span>
              <ChevronDown size={12} aria-hidden="true" />
            </Button>
          }
          options={options}
          currentSource={pane.source}
          onSelect={(source) => onSetSource(pane.id, source)}
        />
      }
      {...windowControls}
    >
      <PaneBody pane={pane} active={meta.isActive} />
    </PaneShell>
  );
}
