"use client";

import * as React from "react";

import { createUuid } from "@/features/workbench/authoring/uuid";
import type { NodeRegistry } from "@/lib/api";
import { reportClientError } from "@/lib/report-client-error";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import type { WorkflowNode } from "../../authoring/types";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import {
  DEFAULT_CELL_CLEANUP_PARAMS,
  type CellCleanupAlgorithm,
  type CellCleanupParams,
  type CellCleanupUndoSnapshot,
} from "../../cell-canvas/cleanup/contract";
import type { EngineConnectNoticeState } from "../use-service-engine-prompt";
import {
  cardLayerChanged,
  cleanupLead,
  cleanupUndoLead,
} from "./canvas-controller-model";

// The dock menu and the advanced panel share a tab-local preference. The
// command can run in the same click that selected a layout, before React's
// next render. No project data or undo history lives in this store.
let preferredLayout: CellCleanupAlgorithm =
  DEFAULT_CELL_CLEANUP_PARAMS.algorithm;
const listeners = new Set<() => void>();
function subscribeLayout(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export function chooseCleanupLayout(layout: CellCleanupAlgorithm) {
  if (preferredLayout === layout) return;
  preferredLayout = layout;
  for (const listener of listeners) listener();
}
export function useCleanupLayout() {
  return React.useSyncExternalStore(
    subscribeLayout,
    () => preferredLayout,
    () => DEFAULT_CELL_CLEANUP_PARAMS.algorithm,
  );
}

/** The cleanup parameters, as the plan function takes them. */
type CleanupPlanner = typeof import("../workbench-cell-canvas-cleanup");
type CleanupPlanInput = Parameters<
  CleanupPlanner["planWorkbenchCanvasCleanup"]
>[0];

interface CleanupHistory {
  targetKey: string;
  stack: readonly CellCleanupUndoSnapshot[];
  toast: { key: string; lead: string } | null;
}

/** Everything the clean-up owner needs from its host. */
export interface UseCanvasCleanupInput {
  readonly workspaceId: string;
  readonly projectId: string | null;
  readonly openGraphId: string | null;
  readonly registry: NodeRegistry | undefined;
  readonly running?: boolean;
  readonly localAuthoringEnabledRef: React.RefObject<boolean>;
  readonly authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  readonly cardLayerRef: React.RefObject<ArtifactCardCanvasState>;
  readonly nodesRef: React.RefObject<WorkflowNode[]>;
  readonly applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  readonly commitCardLayer: (
    updater: (current: ArtifactCardCanvasState) => ArtifactCardCanvasState,
  ) => boolean;
  readonly selectedNodeIdSet: ReadonlySet<string>;
  readonly selectedAgentIds: ReadonlySet<string>;
  readonly nodeInstanceStates: CleanupPlanInput["nodeInstanceStates"];
  readonly collapsedAppendices: CleanupPlanInput["collapsedAppendices"];
  readonly configSections: NonNullable<CleanupPlanInput["configSections"]>;
  readonly cellImageNaturalSizes: NonNullable<
    CleanupPlanInput["imageNaturalSizes"]
  >;
  readonly canvasSectionRef: React.RefObject<HTMLElement | null>;
  readonly cellCanvasHandle: CellCanvasHandle | null;
  readonly setPendingConnectionRoute: React.Dispatch<
    React.SetStateAction<PendingConnectionRoute | null>
  >;
  /** The engine-connect notice: it takes the toast's place while shown. */
  readonly engineConnectNotice: EngineConnectNoticeState | null;
  readonly dismissEngineConnectNotice: () => void;
  readonly cleanupPanelOpen: boolean;
  readonly setCleanupPanelOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly cleanupWrapRef: React.RefObject<HTMLDivElement | null>;
}

/** The canvas tidy-up, its parameters, and its undo stack. */
export interface CanvasCleanup {
  readonly params: CellCleanupParams;
  readonly setParams: (params: CellCleanupParams) => void;
  readonly run: (
    scope: "all" | "selected",
    paramsOverride?: CellCleanupParams,
  ) => Promise<void>;
  readonly undo: () => Promise<void>;
  readonly revertToInitial: () => Promise<void>;
  readonly undoCount: number;
  readonly toast: { readonly key: string; readonly lead: string } | null;
  readonly dismissToast: () => void;
}

/**
 * The canvas clean-up: the plan run, the per-graph undo stack, and the
 * notice that reports them.
 */
export function useCanvasCleanup({
  workspaceId,
  projectId,
  openGraphId,
  registry,
  localAuthoringEnabledRef,
  authoredDocumentRef,
  cardLayerRef,
  nodesRef,
  applyAuthoringCommands,
  commitCardLayer,
  selectedNodeIdSet,
  selectedAgentIds,
  nodeInstanceStates,
  collapsedAppendices,
  configSections,
  cellImageNaturalSizes,
  canvasSectionRef,
  cellCanvasHandle,
  setPendingConnectionRoute,
  engineConnectNotice,
  dismissEngineConnectNotice,
  cleanupPanelOpen,
  setCleanupPanelOpen,
  cleanupWrapRef,
}: UseCanvasCleanupInput): CanvasCleanup {
  const [params, setParams] = React.useState(DEFAULT_CELL_CLEANUP_PARAMS);
  const algorithm = useCleanupLayout();
  const cleanupParams = React.useMemo(
    () => ({ ...params, algorithm }),
    [params, algorithm],
  );
  const setCleanupParams = React.useCallback((next: CellCleanupParams) => {
    chooseCleanupLayout(next.algorithm);
    setParams(next);
  }, []);
  const cleanupTargetKey = `${workspaceId}:${projectId ?? "draft"}:${openGraphId ?? "none"}`;
  const [cleanupHistory, setCleanupHistory] =
    React.useState<CleanupHistory | null>(null);
  const activeCleanupHistory =
    cleanupHistory && cleanupHistory.targetKey === cleanupTargetKey
      ? cleanupHistory
      : null;
  const activeCleanupToast =
    activeCleanupHistory?.toast && !engineConnectNotice
      ? activeCleanupHistory.toast
      : null;
  const cleanupUndoCount = activeCleanupHistory?.stack.length ?? 0;

  React.useEffect(() => {
    if (!cleanupPanelOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setCleanupPanelOpen(false);
      }
    };
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && cleanupWrapRef.current?.contains(target)) {
        return;
      }
      setCleanupPanelOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [cleanupPanelOpen, cleanupWrapRef, setCleanupPanelOpen]);

  // Invalidate pending clicks when the graph changes or the
  // canvas unmounts. An old load must not release a newer click's lock.
  const pending = React.useRef<symbol | null>(null);
  React.useLayoutEffect(() => {
    return () => {
      pending.current = null;
    };
  }, [cleanupTargetKey]);

  const withPlanner = React.useCallback(
    async (apply: (planner: CleanupPlanner) => void) => {
      if (!localAuthoringEnabledRef.current || pending.current) return;
      const request = Symbol();
      pending.current = request;
      try {
        const planner = await import("../workbench-cell-canvas-cleanup");
        if (pending.current === request && localAuthoringEnabledRef.current) {
          apply(planner);
        }
      } catch (error) {
        reportClientError(error, { boundary: "canvas cleanup" });
      } finally {
        if (pending.current === request) pending.current = null;
      }
    },
    [localAuthoringEnabledRef],
  );

  const runCanvasCleanup = React.useCallback(
    async (scope: "all" | "selected", paramsOverride?: CellCleanupParams) => {
      if (!registry) return;
      const selectedIds =
        scope === "selected"
          ? new Set<string>([
              ...selectedNodeIdSet,
              ...selectedAgentIds,
              ...cardLayerRef.current.nodes
                .filter((node) => node.selected)
                .map((node) => node.id),
            ])
          : undefined;
      if (selectedIds && selectedIds.size < 2) return;
      const requestedParams = paramsOverride ?? {
        ...params,
        algorithm: preferredLayout,
      };
      return withPlanner(({ planWorkbenchCanvasCleanup }) => {
        const currentCards = cardLayerRef.current;
        const plan = planWorkbenchCanvasCleanup({
          workspaceId,
          document: authoredDocumentRef.current,
          cardLayer: currentCards,
          registry,
          nodes: nodesRef.current,
          nodeInstanceStates,
          collapsedAppendices,
          configSections,
          imageNaturalSizes: cellImageNaturalSizes,
          selectedCardIds: selectedIds,
          params: requestedParams,
        });
        if (!plan.changed) return;
        if (plan.graphCommands.length > 0) {
          applyAuthoringCommands(plan.graphCommands);
        }
        if (cardLayerChanged(currentCards, plan.nextCardLayer)) {
          commitCardLayer(() => plan.nextCardLayer);
        }
        if (plan.bounds && cellCanvasHandle && canvasSectionRef.current) {
          const rect = canvasSectionRef.current.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            const topLeft = cellCanvasHandle.viewportHandle.screenToWorld(
              rect.left,
              rect.top,
            );
            const bottomRight = cellCanvasHandle.viewportHandle.screenToWorld(
              rect.right,
              rect.bottom,
            );
            const visMinX = Math.min(topLeft.x, bottomRight.x);
            const visMaxX = Math.max(topLeft.x, bottomRight.x);
            const visMinY = Math.min(topLeft.y, bottomRight.y);
            const visMaxY = Math.max(topLeft.y, bottomRight.y);
            const planMaxX = plan.bounds.x + plan.bounds.width;
            const planMaxY = plan.bounds.y + plan.bounds.height;
            const intersects =
              planMaxX > visMinX &&
              plan.bounds.x < visMaxX &&
              planMaxY > visMinY &&
              plan.bounds.y < visMaxY;
            if (!intersects) {
              cellCanvasHandle.viewportHandle.fitBounds(plan.bounds, 0.2, 1);
            }
          }
        }
        setPendingConnectionRoute(null);
        dismissEngineConnectNotice();
        const lead = cleanupLead(scope, plan);
        setCleanupHistory((current) => {
          const sameTarget = current && current.targetKey === cleanupTargetKey;
          const nextStack = sameTarget
            ? [...current.stack, plan.undoSnapshot]
            : [plan.undoSnapshot];
          return {
            targetKey: cleanupTargetKey,
            stack: nextStack,
            toast: { key: createUuid(), lead },
          };
        });
      });
    },
    [
      applyAuthoringCommands,
      cardLayerRef,
      authoredDocumentRef,
      canvasSectionRef,
      cellCanvasHandle,
      cellImageNaturalSizes,
      params,
      cleanupTargetKey,
      collapsedAppendices,
      commitCardLayer,
      configSections,
      dismissEngineConnectNotice,
      withPlanner,
      nodeInstanceStates,
      nodesRef,
      registry,
      selectedAgentIds,
      selectedNodeIdSet,
      setPendingConnectionRoute,
      workspaceId,
    ],
  );

  const restore = React.useCallback(
    async (mode: "step" | "initial") => {
      const stack = activeCleanupHistory?.stack;
      if (!stack?.length) return;
      return withPlanner(
        ({ buildCleanupUndoPlan, mergeCleanupUndoSnapshots }) => {
          const snapshot =
            mode === "initial"
              ? stack.reduce(mergeCleanupUndoSnapshots)
              : stack[stack.length - 1]!;
          const currentCards = cardLayerRef.current;
          const undo = buildCleanupUndoPlan(
            authoredDocumentRef.current,
            currentCards,
            snapshot,
          );
          if (undo.graphCommands.length > 0) {
            applyAuthoringCommands(undo.graphCommands);
          }
          if (cardLayerChanged(currentCards, undo.nextCardLayer)) {
            commitCardLayer(() => undo.nextCardLayer);
          }
          if (mode === "initial" || stack.length === 1) {
            setCleanupHistory(null);
            return;
          }
          setCleanupHistory({
            targetKey: cleanupTargetKey,
            stack: stack.slice(0, -1),
            toast: {
              key: createUuid(),
              lead: cleanupUndoLead(stack.length - 1),
            },
          });
        },
      );
    },
    [
      activeCleanupHistory,
      applyAuthoringCommands,
      cardLayerRef,
      authoredDocumentRef,
      cleanupTargetKey,
      commitCardLayer,
      withPlanner,
    ],
  );
  const undoCanvasCleanup = React.useCallback(() => restore("step"), [restore]);
  const revertCanvasCleanupToInitial = React.useCallback(
    () => restore("initial"),
    [restore],
  );

  const dismissCleanupToast = React.useCallback(
    () =>
      setCleanupHistory((current) =>
        current ? { ...current, toast: null } : null,
      ),
    [],
  );

  return {
    params: cleanupParams,
    setParams: setCleanupParams,
    run: runCanvasCleanup,
    undo: undoCanvasCleanup,
    revertToInitial: revertCanvasCleanupToInitial,
    undoCount: cleanupUndoCount,
    toast: activeCleanupToast,
    dismissToast: dismissCleanupToast,
  };
}
