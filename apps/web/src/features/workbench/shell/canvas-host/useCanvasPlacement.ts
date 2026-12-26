"use client";

import * as React from "react";

import {
  hasBoundAreaField,
  tiffWindowCommands,
  type ScanSource,
} from "../../authoring/tiff-window-commands";
import type { TiffWindow } from "../../artifacts/tiff-window";
import { createUuid } from "@/features/workbench/authoring/uuid";
import { t } from "@/lib/i18n";
import type {
  ArtifactTypeKey,
  NodeRegistry,
  NodeSpec,
  PlacedLibraryItem,
  Port,
} from "@/lib/api";

import { DEFAULT_ARTIFACT_CARD_WIDTH } from "../../artifacts/artifact-card";
import { artifactDropPayload } from "../../artifacts/artifact-drop";
import { canvasAtPoint } from "../../artifacts/artifact-drop-hit-test";
import {
  ARTIFACT_CARD_EDGE_TYPE,
  CARD_INPUT_HANDLE_ID,
  ARTIFACT_CARD_NODE_TYPE,
  type ArtifactCardCanvasState,
  type ArtifactCardEdge,
  type ArtifactCardNode,
} from "../../artifacts/card-presentation";
import { artifactDropGroups } from "../../artifacts/side-panel/library-drag";
import { createNoteNode } from "../../authoring/annotations";
import {
  addEdgeCommand,
  addNodeCommand,
} from "../../authoring/graph-document-adapter";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import { catalogNodeSpecs, isCatalogNode } from "../../authoring/node-catalog";
import {
  isAssemblyDrag,
  isNodeDrag,
  readAssemblyDrag,
  readNodeDrag,
} from "../../authoring/node-drag";
import { taskAssembly, type TaskAssembly } from "../../authoring/task-assembly";
import {
  workflowNodeIsSupported,
  type WorkflowEdge,
  type WorkflowNodeData,
  type XYPosition,
} from "../../authoring/types";
import type { useWorkbenchAuthoringReducer } from "../../authoring/useWorkbenchAuthoringReducer";
import {
  withoutPresentationSelection,
  type useCanvasSelection,
} from "../../authoring/workbench-canvas-selection";
import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import { CELL_SIZE, type WorldPoint } from "../../cell-canvas/cell-model";
import { graphIdOfFrameCard } from "../../cell-canvas/graph-frame-cards";
import type { WorkflowNode } from "../../execution/execution-plan";
import type { UseInStepChoice } from "../dialogs/UseInStepDialog";
import type { useCardLayerCommands } from "../workbench-card-layer";
import { placeNote } from "./canvas-graph-members";
import { fitObstacles } from "./fit-obstacles";
import { graphIdForSteps, graphIdOfCard } from "./graph-placement";
import {
  NEW_STEP_FOOTPRINT_CELLS,
  NEXT_STEP_GAP_CELLS,
  planCommentPlacement,
  planStepPlacement,
  visibleCentre,
} from "./placement";
import type { CanvasFilePlacement } from "./useCanvasFilePlacement";
import { planUseInStep } from "./use-in-step-commands";
import type { CanvasScene } from "./useCanvasScene";

import { freshOperatorCardSize } from "../../cell-canvas/cell-operator-adapter";
import type { PlacedArea } from "../area-commit-reducer";
type ApplyAuthoringCommands = ReturnType<
  typeof useWorkbenchAuthoringReducer
>["applyAuthoringCommands"];
type CommitCardLayer = ReturnType<
  typeof useCardLayerCommands
>["commitCardLayer"];
type CanvasSelection = ReturnType<typeof useCanvasSelection>;

/** Canvas units between the corners of two nodes an assembly places side by side. */
const ASSEMBLY_COLUMN_STEP = 360;

/** Everything the placement owner reads from the controller's state. */
export type UseCanvasPlacementInput = {
  openGraphId: string | null;
  registry: NodeRegistry | undefined;
  localAuthoringEnabled: boolean;
  localAuthoringEnabledRef: React.RefObject<boolean>;
  /** The ids the canvas holds; one selected card anchors a new step. */
  selectedNodeIds: readonly string[];
  /** The canvas's cards, for free-cell placement; null before there is a scene. */
  cellScene: CanvasScene["cellScene"];
  /** The Graph whose frame is under a point, or null outside every frame. */
  graphAtPoint: (point: XYPosition) => string | null;
  canvasSectionRef: React.RefObject<HTMLElement | null>;
  screenToCanvasPoint: (point: XYPosition) => WorldPoint | undefined;
  nodesRef: React.RefObject<WorkflowNode[]>;
  edgesRef: React.RefObject<WorkflowEdge[]>;
  cardLayerRef: React.RefObject<ArtifactCardCanvasState>;
  authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  /** The data a freshly placed catalog node starts with. */
  newCatalogNodeData: (spec: NodeSpec) => WorkflowNodeData;
  applyAuthoringCommands: ApplyAuthoringCommands;
  commitAuthoringCommands: ReturnType<
    typeof useWorkbenchAuthoringReducer
  >["commitAuthoringCommands"];
  commitCardLayer: CommitCardLayer;
  canvasSelection: CanvasSelection;
  cellCanvasHandle: CellCanvasHandle | null;
  /** Where the Library's Place button inserts, when it carries a point. */
  libraryInsertAt: XYPosition | null;
  setLibraryOpen: (open: boolean, insertAt?: XYPosition | null) => void;
  setShapesMenuOpen: (open: boolean) => void;
  setInlineEditingCardId: (cardId: string) => void;
  closeContextualDiscovery: () => void;
  setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  /** Places one card per artifact group in one commit (the file owner's). */
  placeArtifactGroups: CanvasFilePlacement["placeArtifactGroups"];
  /** The middle of the visible canvas, in world space (the file owner's). */
  visibleCanvasPoint: CanvasFilePlacement["visibleCanvasPoint"];
};

/**
 * Putting things on the canvas with buttons and drags: where a new step lands,
 * a step beside another (Review's Corrections), Library files, "Use {n} files
 * in a step", catalog nodes and Task assemblies (with the document
 * `dragover`/`drop` listeners that carry them), output cards pulled off a port,
 * and annotations. Each gesture hands the new thing the whole selection and
 * closes the panel it came from.
 */
export function useCanvasPlacement({
  openGraphId,
  registry,
  localAuthoringEnabled,
  localAuthoringEnabledRef,
  selectedNodeIds,
  cellScene,
  graphAtPoint,
  canvasSectionRef,
  screenToCanvasPoint,
  nodesRef,
  edgesRef,
  cardLayerRef,
  authoredDocumentRef,
  newCatalogNodeData,
  applyAuthoringCommands,
  commitAuthoringCommands,
  commitCardLayer,
  canvasSelection,
  cellCanvasHandle,
  libraryInsertAt,
  setLibraryOpen,
  setShapesMenuOpen,
  setInlineEditingCardId,
  closeContextualDiscovery,
  setRunError,
  placeArtifactGroups,
  visibleCanvasPoint,
}: UseCanvasPlacementInput) {
  /**
   * The middle of the canvas, in flow coordinates: where new things land when
   * nothing says where. The canvas, not the window — the rail and the side
   * panel take the window's left.
   */
  const canvasCenter = React.useCallback(
    (fallback: { x: number; y: number }) => {
      const box = canvasSectionRef.current?.getBoundingClientRect();
      const client =
        box && box.width > 0
          ? { x: box.left + box.width / 2, y: box.top + box.height / 2 }
          : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      return screenToCanvasPoint(client) ?? fallback;
    },
    [canvasSectionRef, screenToCanvasPoint],
  );

  /** The Graph steps of `specs` join beside `cardId`, else at `point`. */
  const graphForSteps = React.useCallback(
    (
      specs: readonly NodeSpec[],
      point: XYPosition,
      cardId: string | null = null,
    ) => {
      const document = authoredDocumentRef.current;
      const graphId =
        cardId === null ? graphAtPoint(point) : graphIdOfCard(document, cardId);
      return graphIdForSteps(document, graphId, specs);
    },
    [authoredDocumentRef, graphAtPoint],
  );

  /**
   * Where steps added without a point land: one cell right of the one selected
   * card and in its Graph, else at the visible centre of the canvas, on free
   * cells.
   */
  const newStepPlace = React.useCallback(
    (specs: readonly NodeSpec[]) => {
      const box = canvasSectionRef.current?.getBoundingClientRect();
      const screen =
        box && box.width > 0
          ? visibleCentre(
              {
                left: box.left,
                top: box.top,
                right: box.right,
                bottom: box.bottom,
              },
              fitObstacles(),
            )
          : { x: window.innerWidth / 2, y: window.innerHeight / 2 };
      const centre = screenToCanvasPoint(screen) ?? { x: 600, y: 280 };
      const [only = null] = selectedNodeIds;
      const selectedCardId = selectedNodeIds.length === 1 ? only : null;
      const graphId = graphForSteps(specs, centre, selectedCardId);
      const position = planStepPlacement({
        centre,
        cards: cellScene?.graph.cards ?? [],
        selectedCardId,
        graphId,
      });
      return { position, graphId };
    },
    [
      canvasSectionRef,
      cellScene,
      graphForSteps,
      screenToCanvasPoint,
      selectedNodeIds,
    ],
  );

  /**
   * A new step placed one cell right of `besideNodeId` on free cells, in the
   * same Graph, bound to `bindings` (Review's Corrections step, §8.3). The node
   * only: the caller puts it in its batch.
   */
  const newStepBeside = React.useCallback(
    (
      spec: NodeSpec,
      besideNodeId: string,
      bindings: Readonly<
        Record<string, { id: string; schema_version: number }>
      >,
    ) => {
      const id = `node-${createUuid()}`;
      const data = newCatalogNodeData(spec);
      data.artifactTypeBindings = { ...data.artifactTypeBindings, ...bindings };
      const beside = nodesRef.current.find((node) => node.id === besideNodeId);
      const centre = beside?.position ?? { x: 600, y: 280 };
      const graphId = graphForSteps([spec], centre, besideNodeId);
      const position = planStepPlacement({
        centre,
        cards: cellScene?.graph.cards ?? [],
        selectedCardId: besideNodeId,
        graphId,
      });
      return addNodeCommand(id, data, position, graphId).node;
    },
    [cellScene, graphForSteps, newCatalogNodeData, nodesRef],
  );

  /**
   * Place on canvas (§9.1 `files.place`): Library files land at the visible
   * centre, one card per type, and take the selection.
   */
  const placeLibraryItems = React.useCallback(
    (items: readonly PlacedLibraryItem[]) => {
      if (items.length === 0 || !localAuthoringEnabledRef.current) return;
      placeArtifactGroups(
        artifactDropGroups(items).map(artifactDropPayload),
        visibleCanvasPoint(),
        true,
      );
    },
    [localAuthoringEnabledRef, placeArtifactGroups, visibleCanvasPoint],
  );

  /**
   * Use {n} files in a step (§9.4): one list card, the new step when one is
   * asked for, and the origin into its input, in one batch; the card and the
   * step take the selection and the camera fits both. Returns the step's id,
   * or null when nothing was changed.
   */
  const putFilesInStep = React.useCallback(
    (choice: UseInStepChoice): string | null => {
      if (!localAuthoringEnabledRef.current) return null;
      const { target } = choice;
      const cards = cardLayerRef.current.nodes;
      const gap = 2 * CELL_SIZE;
      let nodeId: string;
      let targetSpec: WorkflowNodeData["spec"];
      let port: Port | undefined;
      let bindings: Readonly<Record<string, ArtifactTypeKey>>;
      let stepPosition: XYPosition | null = null;
      let addNode: ReturnType<typeof addNodeCommand> | null = null;
      let newStepData: WorkflowNodeData | null = null;
      if (target.kind === "step" && target.nodeId) {
        const node = nodesRef.current.find(
          (candidate) => candidate.id === target.nodeId,
        );
        if (!node || !workflowNodeIsSupported(node.data)) return null;
        nodeId = node.id;
        targetSpec = node.data.spec;
        port = targetSpec.inputs.find(
          (candidate) => candidate.name === target.portName,
        );
        bindings = node.data.artifactTypeBindings;
        stepPosition = node.position;
      } else if (target.spec && isCatalogNode(target.spec)) {
        nodeId = `node-${createUuid()}`;
        newStepData = newCatalogNodeData(target.spec);
        targetSpec = newStepData.spec;
        port = targetSpec.inputs.find(
          (candidate) => candidate.name === target.portName,
        );
        bindings = newStepData.artifactTypeBindings;
      } else {
        return null;
      }
      if (!port) return null;
      const newCardId = `card-${createUuid()}`;
      // Where the step lands, when new: two cells right of the list card.
      const sourceCard = choice.sourceCardId
        ? cards.find((card) => card.id === choice.sourceCardId)
        : undefined;
      const plan = planUseInStep({
        refs: choice.refs,
        how: choice.how,
        nodeId,
        targetSpec,
        port,
        bindings,
        addNode: null,
        sourceCardId: sourceCard?.id ?? null,
        cards: cards.map((card) => ({
          id: card.id,
          value: card.data.artifactRef ?? null,
        })),
        origins: authoredDocumentRef.current.origins,
        edges: edgesRef.current,
        conversions: registry?.artifact_conversions ?? [],
        newCardId,
      });
      if (!plan) {
        setRunError(t("useIn.failed"));
        return null;
      }
      const listCard = cards.find((card) => card.id === plan.card.id);
      const cardWidth =
        listCard?.data.layout?.width ?? DEFAULT_ARTIFACT_CARD_WIDTH;
      let cardPosition: XYPosition;
      if (listCard) {
        cardPosition = listCard.position;
      } else if (stepPosition) {
        cardPosition = {
          x: stepPosition.x - cardWidth - gap,
          y: stepPosition.y,
        };
      } else {
        const centre = visibleCanvasPoint();
        cardPosition = { x: centre.x - cardWidth - gap / 2, y: centre.y };
      }
      if (newStepData) {
        stepPosition = {
          x: cardPosition.x + cardWidth + gap,
          y: cardPosition.y,
        };
        const graphId = graphForSteps(
          [newStepData.spec],
          stepPosition,
          listCard?.id,
        );
        addNode = addNodeCommand(nodeId, newStepData, stepPosition, graphId);
      }
      const cardGraphId = addNode
        ? (addNode.node.graph_id ?? null)
        : graphIdOfCard(authoredDocumentRef.current, nodeId);
      const committed = commitCardLayer((current) => {
        const cleared = withoutPresentationSelection(current);
        if (plan.card.kind === "update") {
          return {
            ...cleared,
            nodes: cleared.nodes.map((node) =>
              node.id === plan.card.id
                ? {
                    ...node,
                    selected: true,
                    data: { ...node.data, artifactRef: plan.card.value },
                  }
                : node,
            ),
          };
        }
        const added: ArtifactCardNode = {
          id: plan.card.id,
          type: ARTIFACT_CARD_NODE_TYPE,
          graphId: cardGraphId,
          position: cardPosition,
          selected: true,
          data: { layout: null, mode: null, artifactRef: plan.card.value },
        };
        return { ...cleared, nodes: [...cleared.nodes, added] };
      });
      if (!committed) return null;
      applyAuthoringCommands([...(addNode ? [addNode] : []), ...plan.commands]);
      canvasSelection.selectOnly({
        nodeIds: [nodeId],
        cardIds: [plan.card.id],
      });
      if (cellCanvasHandle && stepPosition) {
        const footprintWidth = NEW_STEP_FOOTPRINT_CELLS.widthCells * CELL_SIZE;
        const footprintHeight =
          NEW_STEP_FOOTPRINT_CELLS.heightCells * CELL_SIZE;
        const left = Math.min(cardPosition.x, stepPosition.x);
        const top = Math.min(cardPosition.y, stepPosition.y);
        const right = Math.max(
          cardPosition.x + cardWidth,
          stepPosition.x + footprintWidth,
        );
        const bottom = Math.max(
          cardPosition.y + footprintHeight,
          stepPosition.y + footprintHeight,
        );
        cellCanvasHandle.viewportHandle.fitBounds(
          { x: left, y: top, width: right - left, height: bottom - top },
          0.2,
          1,
        );
      }
      return nodeId;
    },
    [
      applyAuthoringCommands,
      cardLayerRef,
      authoredDocumentRef,
      canvasSelection,
      cellCanvasHandle,
      commitCardLayer,
      edgesRef,
      graphForSteps,
      localAuthoringEnabledRef,
      newCatalogNodeData,
      nodesRef,
      registry?.artifact_conversions,
      setRunError,
      visibleCanvasPoint,
    ],
  );

  /** Where steps go: with their corner at `at`, else by `newStepPlace`. */
  const stepPlace = React.useCallback(
    (specs: readonly NodeSpec[], at: XYPosition | null | undefined) => {
      const position = at ?? libraryInsertAt;
      if (!position) return newStepPlace(specs);
      return { position, graphId: graphForSteps(specs, position) };
    },
    [graphForSteps, libraryInsertAt, newStepPlace],
  );

  const addCatalogNode = React.useCallback(
    (spec: NodeSpec, at?: XYPosition) => {
      if (!isCatalogNode(spec)) return;
      const id = `node-${createUuid()}`;
      const { position, graphId } = stepPlace([spec], at);
      const data = newCatalogNodeData(spec);
      applyAuthoringCommands([addNodeCommand(id, data, position, graphId)]);
      canvasSelection.selectOnly({ nodeIds: [id] });
      setLibraryOpen(false);
      closeContextualDiscovery();
    },
    [
      applyAuthoringCommands,
      canvasSelection,
      closeContextualDiscovery,
      newCatalogNodeData,
      setLibraryOpen,
      stepPlace,
    ],
  );

  /**
   * Places a Task's assembly with its corner at `at`: every node and engine in
   * a row, left to right in the order the Nodes tab stacks them, wired as it
   * showed them. A file slot is left out, so its input stays open for a file.
   */
  const addTaskAssembly = React.useCallback(
    (assembly: TaskAssembly, at?: XYPosition) => {
      if (assembly.parts.some(({ spec }) => spec && !isCatalogNode(spec)))
        return;
      const specs = assembly.parts.flatMap(({ spec }) => spec ?? []);
      const { position: origin, graphId } = stepPlace(specs, at);
      const ids = new Map<string, string>();
      const commands: GraphCommand[] = [];
      let column = 0;
      for (const part of assembly.parts) {
        if (!part.spec) continue;
        const id = `node-${createUuid()}`;
        ids.set(part.key, id);
        commands.push(
          addNodeCommand(
            id,
            newCatalogNodeData(part.spec),
            { x: origin.x + column * ASSEMBLY_COLUMN_STEP, y: origin.y },
            graphId,
          ),
        );
        column += 1;
      }
      for (const wire of assembly.wires) {
        const source = ids.get(wire.source);
        const target = ids.get(wire.target);
        if (!source || !target) continue;
        commands.push(
          addEdgeCommand(
            {
              source,
              sourcePort: wire.sourcePort,
              target,
              targetPort: wire.targetPort,
              targetPlug: null,
            },
            { enabled: true, collectionMode: "direct" },
            `edge-${createUuid()}`,
          ),
        );
      }
      if (commands.length === 0) return;
      applyAuthoringCommands(commands);
      canvasSelection.selectOnly({ nodeIds: [...ids.values()] });
      setLibraryOpen(false);
      closeContextualDiscovery();
    },
    [
      applyAuthoringCommands,
      canvasSelection,
      closeContextualDiscovery,
      newCatalogNodeData,
      setLibraryOpen,
      stepPlace,
    ],
  );

  // A node dragged from the Nodes tab lands where it is dropped. The listeners
  // sit on the document, as the artifact drop's do, so a drop anywhere over
  // the canvas is seen whichever layer is under the pointer.
  React.useEffect(() => {
    const overCanvas = (event: DragEvent) =>
      event.dataTransfer !== null &&
      (isNodeDrag(event.dataTransfer) || isAssemblyDrag(event.dataTransfer)) &&
      localAuthoringEnabled &&
      canvasAtPoint(event.clientX, event.clientY);
    const onDragOver = (event: DragEvent) => {
      if (!overCanvas(event)) return;
      event.preventDefault();
      event.dataTransfer!.dropEffect = "copy";
    };
    const onDrop = (event: DragEvent) => {
      if (!overCanvas(event)) return;
      const point = screenToCanvasPoint({ x: event.clientX, y: event.clientY });
      if (!point) return;
      const carried = readAssemblyDrag(event.dataTransfer!);
      if (carried) {
        const task = registry?.tasks.find((t) => t.slug === carried.task);
        const assembly =
          task && registry
            ? taskAssembly(
                task,
                catalogNodeSpecs(registry, openGraphId),
                carried.engines,
              )
            : null;
        if (!assembly) return;
        event.preventDefault();
        addTaskAssembly(assembly, point);
        return;
      }
      const spec = readNodeDrag(event.dataTransfer!, registry?.nodes ?? []);
      if (!spec) return;
      event.preventDefault();
      addCatalogNode(spec, point);
    };
    document.addEventListener("dragover", onDragOver);
    document.addEventListener("drop", onDrop);
    return () => {
      document.removeEventListener("dragover", onDragOver);
      document.removeEventListener("drop", onDrop);
    };
  }, [
    addCatalogNode,
    addTaskAssembly,
    localAuthoringEnabled,
    openGraphId,
    registry,
    screenToCanvasPoint,
  ]);

  /**
   * Places an output card fed by one port, in the Graph of the step it shows.
   * Its id once committed, else null.
   */
  const placeOutputCard = React.useCallback(
    (
      sourceNodeId: string,
      portName: string,
      flowPosition: XYPosition,
      avoidDuplicate = false,
      avoidWorkflowEdges = false,
    ): string | null => {
      const cardId = `card-${createUuid()}`;
      const link: ArtifactCardEdge = {
        id: `card-link-${createUuid()}`,
        type: ARTIFACT_CARD_EDGE_TYPE,
        source: sourceNodeId,
        target: cardId,
        targetHandle: CARD_INPUT_HANDLE_ID,
        data: { sourcePortName: portName },
      };
      const placedCard: ArtifactCardNode = {
        id: cardId,
        type: ARTIFACT_CARD_NODE_TYPE,
        graphId: graphIdOfCard(authoredDocumentRef.current, sourceNodeId),
        position: flowPosition,
        selected: true,
        data: {
          layout: null,
          mode: "artifact",
          artifactRef: null,
        },
      };
      const committed = commitCardLayer((current) => {
        if (
          avoidDuplicate &&
          (current.edges.some((edge) => edge.source === sourceNodeId) ||
            (avoidWorkflowEdges &&
              edgesRef.current.some(
                (edge) =>
                  edge.source === sourceNodeId && edge.data?.enabled !== false,
              )))
        )
          return current;
        const cleared = withoutPresentationSelection(current);
        return {
          ...cleared,
          nodes: [...cleared.nodes, placedCard],
          edges: [...cleared.edges, link],
        };
      });
      // The card the person just pulled out is what they hold next, not the
      // node it came from.
      if (committed) canvasSelection.clearWorkflowSelection();
      setLibraryOpen(false);
      closeContextualDiscovery();
      return committed ? cardId : null;
    },
    [
      authoredDocumentRef,
      canvasSelection,
      closeContextualDiscovery,
      commitCardLayer,
      edgesRef,
      setLibraryOpen,
    ],
  );

  const addNote = React.useCallback(
    (position: XYPosition, graphId: string | null) => {
      const note = createNoteNode(position, graphId);
      const committed = commitCardLayer((current) => placeNote(current, note));
      setShapesMenuOpen(false);
      setLibraryOpen(false);
      if (!committed) return null;
      canvasSelection.clearWorkflowSelection();
      setInlineEditingCardId(note.id);
      return note.id;
    },
    [
      canvasSelection,
      commitCardLayer,
      setInlineEditingCardId,
      setLibraryOpen,
      setShapesMenuOpen,
    ],
  );

  /** Adds a note with its corner at `at`, else mid-canvas. */
  const addAnnotation = React.useCallback(
    (_kind?: string, at?: { x: number; y: number }) => {
      const center = canvasCenter({ x: 480, y: 240 });
      const position = at ?? { x: center.x - 80, y: center.y - 60 };
      return addNote(position, graphAtPoint(at ?? center));
    },
    [addNote, canvasCenter, graphAtPoint],
  );

  /**
   * Adds a note beside the held cards. It joins the Graph they are all in, and
   * stays outside a Graph that is held itself.
   */
  const addComment = React.useCallback(() => {
    const graphIds = new Set(
      selectedNodeIds.map((id) =>
        graphIdOfFrameCard(id) === null
          ? graphIdOfCard(authoredDocumentRef.current, id)
          : null,
      ),
    );
    const [only = null] = graphIds;
    const graphId = graphIds.size === 1 ? only : null;
    const at = planCommentPlacement(
      cellScene?.graph.cards ?? [],
      selectedNodeIds,
      graphId,
    );
    return at ? addNote(at, graphId) : null;
  }, [addNote, authoredDocumentRef, cellScene, selectedNodeIds]);

  const placeTiffWindow = React.useCallback(
    (
      spec: NodeSpec,
      source: ScanSource,
      window: TiffWindow,
      whole: boolean,
      stepId?: string,
    ): PlacedArea | null => {
      const canEdit = localAuthoringEnabledRef.current;
      if (!canEdit || !registry) return null;
      const config = {
        ...window,
        scope: whole ? "Whole TIFF page" : "Selected area",
      };
      if (stepId) {
        const step = nodesRef.current.find((node) => node.id === stepId);
        if (!step || hasBoundAreaField(stepId, authoredDocumentRef.current))
          return null;
        const commit = commitAuthoringCommands(
          tiffWindowCommands({
            kind: "edit",
            data: step.data,
            nodeId: stepId,
            window,
            whole,
            canEdit,
          }),
        );
        return { nodeId: stepId, config, commit };
      }
      const nodeId = `node-${createUuid()}`;
      const beside =
        (source.kind === "output" ? source.nodeId : source.cardId) ?? null;
      const centre = newStepPlace([spec]).position;
      const graphId = graphForSteps([spec], centre, beside);
      const size = freshOperatorCardSize(spec, registry);
      const widthCells = Math.ceil(size.width / CELL_SIZE);
      const footprint = {
        widthCells:
          widthCells +
          NEXT_STEP_GAP_CELLS +
          Math.ceil(DEFAULT_ARTIFACT_CARD_WIDTH / CELL_SIZE),
        heightCells: Math.max(
          Math.ceil(size.height / CELL_SIZE),
          Math.ceil(DEFAULT_ARTIFACT_CARD_WIDTH / CELL_SIZE),
        ),
      };
      const position = planStepPlacement({
        centre,
        cards: cellScene?.graph.cards ?? [],
        selectedCardId: beside,
        graphId,
        footprint,
      });
      const commands = tiffWindowCommands({
        kind: "create",
        data: newCatalogNodeData(spec),
        nodeId,
        window,
        whole,
        source,
        position,
        graphId,
        linkId: `${source.kind === "output" ? "edge" : "origin"}-${createUuid()}`,
        canEdit,
      });
      if (!commands.length) return null;
      const commit = commitAuthoringCommands(commands);
      placeOutputCard(nodeId, "window", {
        x: position.x + (widthCells + NEXT_STEP_GAP_CELLS) * CELL_SIZE,
        y: position.y,
      });
      return { nodeId, config, commit };
    },
    [
      commitAuthoringCommands,
      registry,
      authoredDocumentRef,
      cellScene,
      graphForSteps,
      localAuthoringEnabledRef,
      newCatalogNodeData,
      newStepPlace,
      nodesRef,
      placeOutputCard,
    ],
  );

  return {
    placeTiffWindow,
    newStepBeside,
    placeLibraryItems,
    putFilesInStep,
    addCatalogNode,
    addTaskAssembly,
    placeOutputCard,
    addAnnotation,
    addComment,
  };
}

export type CanvasPlacement = ReturnType<typeof useCanvasPlacement>;
