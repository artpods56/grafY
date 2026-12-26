"use client";

import * as React from "react";

import { createUuid } from "@/features/workbench/authoring/uuid";
import {
  type NodeRegistry,
  type NodeSpec,
  type PlacedLibraryItem,
  type Port,
} from "@/lib/api";
import { createArtifact, createdArtifactToRef } from "@/lib/api/artifacts";

import {
  cardArtifactRefs,
  type ArtifactCardValue,
} from "../../artifacts/artifact-card";
import {
  artifactCardConnectionValue,
  artifactCardOutputPort,
  artifactDiscoverySourceTitle,
} from "../../artifacts/artifact-connections";
import {
  artifactDropCommands,
  artifactDropPayload,
  resolveArtifactDrop,
} from "../../artifacts/artifact-drop";
import type {
  ArtifactCardCanvasState,
  ArtifactCardNode,
} from "../../artifacts/card-presentation";
import { getDefaultPayloadForType } from "../../artifacts/editors/registry";
import { findInputPort } from "../../authoring/config-input-ports";
import { siblingAnswerFormatCommands } from "./siblingAnswerFormatCommands";
import {
  connectionRouteSelection,
  isServicePortMeta,
} from "../../authoring/connection-routes";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import {
  addEdgeCommand,
  addNodeCommand,
} from "../../authoring/graph-document-adapter";
import { isConnectionAccepted } from "../../authoring/graph-authoring";
import {
  catalogNodeSpecs,
  downstreamCandidatesFromOutput,
  upstreamCandidatesFromInput,
  type ContextualCandidate,
  type ContextualRouteChoice,
} from "../../authoring/node-catalog";
import {
  defaultNodeConfig,
  resolveInstancePorts,
  portMetaForPort,
  workflowNodeIsSupported,
  type GraphConnection,
  type PortMeta,
  type WorkflowEdge,
  type WorkflowNode,
  type XYPosition,
} from "../../authoring/types";
import type { CanvasSelection } from "../../authoring/workbench-canvas-selection";
import type {
  ContextualDiscoverySession,
  DiscoveryPlacement,
} from "../../cell-canvas/ContextualNodeDiscovery";
import {
  CELL_SIZE,
  cellToWorldOrigin,
  type CellRect,
} from "../../cell-canvas/cell-model";
import { nearestFreeRect } from "../../cell-canvas/discovery-slot";
import {
  discoveryValuesForPort,
  type DiscoveryValueOption,
} from "../../cell-canvas/discovery-values";
import {
  mayPlaceOnInitiatingCanvas,
  type CanvasPlacementTarget,
} from "../initiatingGraphPlacement";
import type { WireDropEngineConnect } from "../use-service-engine-prompt";
import { artifactCardFootprint } from "../workbench-artifact-cards";
import { graphIdForSteps, graphIdOfCard } from "./graph-placement";

/** A new Answer format opens on its field editor, which needs room for a few lines. */
const NEW_ANSWER_FORMAT_LAYOUT = { width: 350, bodyHeight: 250 };

export interface UseCanvasDiscoveryInput {
  workspaceId: string;
  openGraphId: string | null;
  registry: NodeRegistry | undefined;
  canEditProject: boolean;
  localAuthoringEnabled: boolean;
  localAuthoringEnabledRef: React.RefObject<boolean>;
  running?: boolean;
  nodes: readonly WorkflowNode[];
  nodesRef: React.RefObject<WorkflowNode[]>;
  edgesRef: React.RefObject<WorkflowEdge[]>;
  authoredDocumentRef: React.RefObject<AuthoredGraphDocument>;
  activeCardLayer: ArtifactCardCanvasState;
  /** The cards a new one must not land on. */
  cards: readonly CellRect[] | undefined;
  /** The Graph whose frame is under a point, or null outside every frame. */
  graphAtPoint: (point: XYPosition) => string | null;
  libraryItemsByArtifactId: ReadonlyMap<string, PlacedLibraryItem>;
  canvasTargetRef: React.RefObject<CanvasPlacementTarget | null>;
  contextualDiscovery: ContextualDiscoverySession | null;
  openContextualDiscovery: (session: ContextualDiscoverySession) => void;
  closeContextualDiscovery: () => void;
  addArtifactCard: (
    value: ArtifactCardValue,
    position: XYPosition,
    layout?: ArtifactCardNode["data"]["layout"],
    graphId?: string | null,
  ) => string | null;
  setInlineEditingCardId: React.Dispatch<React.SetStateAction<string | null>>;
  applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
  canvasSelection: {
    readonly selectOnly: (
      selection: Pick<CanvasSelection, "nodeIds" | "cardIds">,
    ) => void;
  };
  chooseProvider: (
    spec: NodeSpec,
    choice: ContextualRouteChoice,
    placedPosition: WireDropEngineConnect["placedPosition"],
  ) => void;
  connectFromWireDrop: (args: WireDropEngineConnect) => void;
  setRunError: React.Dispatch<React.SetStateAction<string | null>>;
  clearRunError: () => void;
}

export interface CanvasDiscovery {
  handleConnectionDrop: (drop: {
    fromNode: WorkflowNode;
    port: Port;
    portName: string;
    plugId?: string;
    meta: PortMeta;
    slot: CellRect;
    enterFrom?: XYPosition;
  }) => void;
  pickDiscoveryValue: (option: DiscoveryValueOption) => void;
  handleArtifactCardConnectionDrop: (drop: {
    cardId: string;
    slot: CellRect;
    enterFrom?: XYPosition;
  }) => boolean;
  confirmContextualDiscovery: (
    candidate: ContextualCandidate,
    choice: ContextualRouteChoice,
    placement: DiscoveryPlacement,
  ) => void;
  activeContextualDiscovery: ContextualDiscoverySession | null;
  activeServicePort: {
    readonly cardId: string;
    readonly portId: string;
  } | null;
}

type TargetSlotOccupancy = {
  readonly nodePresent: boolean;
  readonly plugPresent: boolean;
  readonly edgeIds: readonly string[];
  readonly originIds: readonly string[];
};

function targetSlotOccupancy(
  target: {
    readonly nodeId: string;
    readonly portName: string;
    readonly plugId: string | null;
  },
  nodes: readonly WorkflowNode[],
  edges: readonly WorkflowEdge[],
  origins: readonly AuthoredGraphDocument["origins"][number][],
): TargetSlotOccupancy {
  const node = nodes.find((candidate) => candidate.id === target.nodeId);
  const plugPresent =
    target.plugId === null
      ? true
      : Boolean(
          node?.data.inputPlugs.some(
            (plug) =>
              plug.id === target.plugId && plug.portName === target.portName,
          ),
        );
  const edgeIds = edges
    .filter(
      (edge) =>
        edge.data?.enabled !== false &&
        edge.target === target.nodeId &&
        edge.targetPort === target.portName &&
        (edge.targetPlug ?? null) === target.plugId,
    )
    .map((edge) => edge.id)
    .sort();
  const originIds = origins
    .filter(
      (origin) =>
        origin.to_node === target.nodeId &&
        origin.to_port === target.portName &&
        (origin.to_plug ?? null) === target.plugId,
    )
    .map((origin) => origin.id)
    .sort();
  return {
    nodePresent: Boolean(node),
    plugPresent,
    edgeIds,
    originIds,
  };
}

function sameSlotOccupancy(
  before: TargetSlotOccupancy,
  after: TargetSlotOccupancy,
): boolean {
  return (
    before.nodePresent === after.nodePresent &&
    before.plugPresent === after.plugPresent &&
    before.edgeIds.length === after.edgeIds.length &&
    before.edgeIds.every((id, index) => id === after.edgeIds[index]) &&
    before.originIds.length === after.originIds.length &&
    before.originIds.every((id, index) => id === after.originIds[index])
  );
}

export function useCanvasDiscovery({
  workspaceId,
  openGraphId,
  registry,
  canEditProject,
  localAuthoringEnabled,
  localAuthoringEnabledRef,
  nodes,
  nodesRef,
  edgesRef,
  authoredDocumentRef,
  activeCardLayer,
  cards,
  graphAtPoint,
  libraryItemsByArtifactId,
  canvasTargetRef,
  contextualDiscovery,
  openContextualDiscovery,
  closeContextualDiscovery,
  addArtifactCard,
  setInlineEditingCardId,
  applyAuthoringCommands,
  canvasSelection,
  chooseProvider,
  connectFromWireDrop,
  setRunError,
  clearRunError,
}: UseCanvasDiscoveryInput): CanvasDiscovery {
  const canAuthor = canEditProject && localAuthoringEnabled;
  const cardsRef = React.useRef(cards);
  React.useLayoutEffect(() => {
    cardsRef.current = cards;
  }, [cards]);

  const handleConnectionDrop = React.useCallback(
    ({
      fromNode,
      port,
      portName,
      plugId,
      meta,
      slot,
      enterFrom,
    }: {
      fromNode: WorkflowNode;
      port: Port;
      portName: string;
      plugId?: string;
      meta: PortMeta;
      slot: CellRect;
      enterFrom?: XYPosition;
    }) => {
      if (!registry || !canAuthor) return;
      const upstream = meta.direction === "input";
      const catalogNodes = catalogNodeSpecs(registry, openGraphId);
      const candidates =
        port.direction === "input"
          ? upstreamCandidatesFromInput({
              targetPort: { ...port, direction: "input" },
              targetMeta: meta,
              targetSpec: fromNode.data.spec,
              registry,
              nodes: catalogNodes,
            })
          : downstreamCandidatesFromOutput({
              sourcePort: {
                ...port,
                shape: meta.shape,
                direction: "output",
              },
              sourceMeta: meta,
              sourceFeed: meta.feed ?? null,
              registry,
              nodes: catalogNodes,
            });
      // An input also takes a value: a new one of its scalar type, or one
      // from the Library, either placed as a card and wired in as an origin.
      const values =
        port.direction === "input" && !isServicePortMeta(meta)
          ? discoveryValuesForPort({
              port,
              libraryItems: libraryItemsByArtifactId.values(),
              bindings: fromNode.data.artifactTypeBindings,
              conversions: registry.artifact_conversions,
              catalog: registry.artifact_types,
            })
          : undefined;
      openContextualDiscovery({
        graphId: openGraphId,
        sourceNodeId: fromNode.id,
        sourceEndpoint: {
          kind: "port",
          portName,
          plugId,
          direction: meta.direction,
          meta,
        },
        sourcePortTitle: port.title ?? port.name,
        direction: upstream ? "upstream" : "downstream",
        slot,
        enterFrom,
        candidates,
        ...(values ? { values } : {}),
      });
    },
    [
      canAuthor,
      libraryItemsByArtifactId,
      openGraphId,
      openContextualDiscovery,
      registry,
    ],
  );

  /**
   * A value picked from a wire dropped off an input: its card lands in the
   * drop slot, its right edge where the slot's is so it stays clear of the
   * node, and an origin from that card fills the input. A new value is
   * created first, from the starter its type's editor gives.
   */
  const pickDiscoveryValue = React.useCallback(
    (option: DiscoveryValueOption) => {
      const session = contextualDiscovery;
      if (!session || !registry || !canAuthor) return;
      const endpoint = session.sourceEndpoint;
      if (endpoint.kind !== "port" || endpoint.direction !== "input") return;
      const target = {
        nodeId: session.sourceNodeId,
        portName: endpoint.portName,
        plugId: endpoint.plugId ?? null,
      };
      const { slot } = session;
      closeContextualDiscovery();
      const place = (
        value: Parameters<typeof artifactDropPayload>[0],
        layout: ArtifactCardNode["data"]["layout"] = null,
      ) => {
        const node = nodesRef.current.find(
          (candidate) => candidate.id === target.nodeId,
        );
        if (!node || !workflowNodeIsSupported(node.data)) return null;
        const port = findInputPort(node.data.spec, target.portName);
        const payload = artifactDropPayload(value);
        const fits =
          port &&
          resolveArtifactDrop(
            payload,
            port,
            node.data.artifactTypeBindings,
            registry.artifact_conversions,
            node.data.spec,
          );
        if (!port || !fits) {
          setRunError(
            "That input no longer takes this value: the port refuses the type, or two conversions tie.",
          );
          return null;
        }
        const footprint = artifactCardFootprint({
          data: { artifactRef: value, layout, mode: null },
        });
        const widthCells = footprint.width / CELL_SIZE;
        // The card's right edge keeps the slot's, so the wire stays short.
        const spot = nearestFreeRect(
          {
            col: slot.col + slot.widthCells - widthCells,
            row: slot.row,
            widthCells,
            heightCells: footprint.height / CELL_SIZE,
          },
          cardsRef.current ?? [],
        );
        const cardId = addArtifactCard(
          value,
          cellToWorldOrigin(spot.col, spot.row),
          layout,
          node.graphId,
        );
        if (!cardId) return null;
        const commands = artifactDropCommands(
          payload,
          target,
          port,
          node.data.artifactTypeBindings,
          {
            targetSpec: node.data.spec,
            edges: edgesRef.current,
            origins: authoredDocumentRef.current.origins,
            conversions: registry.artifact_conversions,
          },
          cardId,
        );
        if (commands?.length) applyAuthoringCommands(commands);
        clearRunError();
        return cardId;
      };
      if (option.kind === "library") {
        place(option.value);
        return;
      }
      const initiating = canvasTargetRef.current;
      const initiatingSlot = targetSlotOccupancy(
        target,
        nodesRef.current,
        edgesRef.current,
        authoredDocumentRef.current.origins,
      );
      const { id, schema_version } = option.artifactType;
      void createArtifact(workspaceId, {
        artifact_type: id,
        schema_version,
        payload:
          option.kind === "starter"
            ? option.payload
            : getDefaultPayloadForType(id, schema_version),
      })
        .then((created) => {
          if (
            !mayPlaceOnInitiatingCanvas({
              authoringEnabled: localAuthoringEnabledRef.current,
              active: canvasTargetRef.current,
              initiating,
            })
          )
            return;
          const currentSlot = targetSlotOccupancy(
            target,
            nodesRef.current,
            edgesRef.current,
            authoredDocumentRef.current.origins,
          );
          if (
            !currentSlot.nodePresent ||
            !currentSlot.plugPresent ||
            !sameSlotOccupancy(initiatingSlot, currentSlot)
          ) {
            return;
          }
          // A new value is empty: what it needs next is to be written. A card
          // opened while this one was being created keeps its editor.
          const cardId = place(
            createdArtifactToRef(created),
            id === "json.schema" ? NEW_ANSWER_FORMAT_LAYOUT : null,
          );
          if (cardId) setInlineEditingCardId((current) => current ?? cardId);
        })
        .catch((error: unknown) =>
          setRunError(
            error instanceof Error
              ? error.message
              : "The new value could not be created.",
          ),
        );
    },
    [
      addArtifactCard,
      applyAuthoringCommands,
      authoredDocumentRef,
      canvasTargetRef,
      clearRunError,
      closeContextualDiscovery,
      contextualDiscovery,
      edgesRef,
      canAuthor,
      localAuthoringEnabledRef,
      nodesRef,
      registry,
      setInlineEditingCardId,
      setRunError,
      workspaceId,
    ],
  );

  const handleArtifactCardConnectionDrop = React.useCallback(
    ({
      cardId,
      slot,
      enterFrom,
    }: {
      cardId: string;
      slot: CellRect;
      enterFrom?: XYPosition;
    }): boolean => {
      if (!registry || !canAuthor) return false;
      const card = activeCardLayer.nodes.find((node) => node.id === cardId);
      const value =
        card && artifactCardConnectionValue(card, activeCardLayer.edges, nodes);
      if (!card || !value || !cardArtifactRefs(value).length) return false;
      const port = artifactCardOutputPort(value);
      const candidates = downstreamCandidatesFromOutput({
        sourcePort: port,
        sourceMeta: portMetaForPort(port, port.shape),
        sourceFeed: null,
        registry,
        nodes: catalogNodeSpecs(registry, openGraphId),
        includeProjections: false,
      })
        .map((candidate) => ({
          ...candidate,
          choices: candidate.choices.filter((choice) => {
            if (
              choice.route.kind === "projection" ||
              choice.route.kind === "projection-conversion"
            )
              return false;
            const binding = choice.route.artifactTypeBinding;
            const bindings =
              binding?.endpoint === "target"
                ? { [binding.variable]: binding.artifactType }
                : {};
            const resolution = resolveArtifactDrop(
              artifactDropPayload(value),
              choice.candidatePort,
              bindings,
              registry.artifact_conversions,
              resolveInstancePorts(
                candidate.spec,
                defaultNodeConfig(candidate.spec),
              ),
            );
            return (
              resolution !== null &&
              resolution.collectionMode === choice.collectionMode &&
              JSON.stringify(resolution.conversionPath) ===
                JSON.stringify(
                  choice.route.conversionPath.map((conversion) => ({
                    id: conversion.key.id,
                    version: conversion.key.version,
                  })),
                )
            );
          }),
        }))
        .filter((candidate) => candidate.choices.length > 0);
      openContextualDiscovery({
        graphId: openGraphId,
        sourceNodeId: card.id,
        sourceEndpoint: { kind: "artifact-card" },
        sourcePortTitle: artifactDiscoverySourceTitle(
          value,
          registry.artifact_types,
        ),
        direction: "downstream",
        slot,
        enterFrom,
        candidates,
      });
      return true;
    },
    [
      activeCardLayer.edges,
      activeCardLayer.nodes,
      canAuthor,
      nodes,
      openGraphId,
      openContextualDiscovery,
      registry,
    ],
  );

  const confirmContextualDiscovery = React.useCallback(
    (
      candidate: ContextualCandidate,
      choice: ContextualRouteChoice,
      placement: DiscoveryPlacement,
    ) => {
      if (
        !contextualDiscovery ||
        !registry ||
        !canAuthor ||
        contextualDiscovery.sourceEndpoint.kind === "node"
      )
        return;
      // A port prompt places the provider through the engine reducer, which
      // also writes a shared binding and chooses who stays selected.
      if (contextualDiscovery.trigger === "port_prompt") {
        chooseProvider(candidate.spec, choice, placement.position);
        return;
      }

      const upstream = contextualDiscovery.direction === "upstream";
      const id = `node-${createUuid()}`;
      const { data, plugId, position: placedPosition } = placement;
      const edgeId = `edge-${createUuid()}`;
      const selection = connectionRouteSelection(choice.route);
      const document = authoredDocumentRef.current;
      // Next to the frame of its source, a step still joins that Graph.
      const graphId = graphIdForSteps(
        document,
        graphAtPoint(placedPosition) ??
          graphIdOfCard(document, contextualDiscovery.sourceNodeId),
        [data.spec],
      );
      const nodeCommand = addNodeCommand(id, data, placedPosition, graphId);

      if (contextualDiscovery.sourceEndpoint.kind === "artifact-card") {
        const card = activeCardLayer.nodes.find(
          (node) => node.id === contextualDiscovery.sourceNodeId,
        );
        const value =
          card &&
          artifactCardConnectionValue(
            card,
            activeCardLayer.edges,
            nodesRef.current,
          );
        if (!value) return;
        const commands = artifactDropCommands(
          artifactDropPayload(value),
          {
            nodeId: id,
            portName: choice.candidatePort.name,
            plugId: plugId ?? null,
          },
          choice.candidatePort,
          data.artifactTypeBindings,
          {
            targetSpec: data.spec,
            edges: edgesRef.current,
            origins: authoredDocumentRef.current.origins,
            conversions: registry.artifact_conversions,
          },
          card.id,
        );
        if (!commands) return;
        applyAuthoringCommands([nodeCommand, ...commands]);
        canvasSelection.selectOnly({ nodeIds: [id] });
        closeContextualDiscovery();
        clearRunError();
        return;
      }

      const existingPort = contextualDiscovery.sourceEndpoint;
      if (
        upstream &&
        existingPort.direction === "input" &&
        isServicePortMeta(existingPort.meta)
      ) {
        connectFromWireDrop({
          consumerNodeId: contextualDiscovery.sourceNodeId,
          servicePortName: existingPort.portName,
          spec: candidate.spec,
          choice,
          placedPosition,
        });
        closeContextualDiscovery();
        return;
      }

      const edgeConnection: GraphConnection = upstream
        ? {
            source: id,
            sourcePort: choice.candidatePort.name,
            target: contextualDiscovery.sourceNodeId,
            targetPort: existingPort.portName,
            targetPlug: existingPort.plugId ?? null,
          }
        : {
            source: contextualDiscovery.sourceNodeId,
            sourcePort: existingPort.portName,
            target: id,
            targetPort: choice.candidatePort.name,
            targetPlug: plugId ?? null,
          };

      if (
        !isConnectionAccepted(
          edgeConnection,
          [...nodesRef.current, { id, data }],
          edgesRef.current,
          registry.artifact_types,
          registry.artifact_conversions,
          null,
          authoredDocumentRef.current.origins,
        )
      ) {
        closeContextualDiscovery();
        setRunError(
          "This input is already connected or no longer accepts this connection.",
        );
        return;
      }

      const edgeCommand = addEdgeCommand(
        edgeConnection,
        {
          enabled: true,
          collectionMode: choice.collectionMode,
          projection: selection.projection
            ? { path: [...selection.projection.path] }
            : undefined,
          conversionPath: selection.conversionPath.map((conversion) => ({
            id: conversion.id,
            version: conversion.version,
          })),
        },
        edgeId,
      );

      applyAuthoringCommands([
        nodeCommand,
        edgeCommand,
        // Make table under an extraction also reads the format the extraction
        // reads: copied in this same command, rewirable on its own afterwards.
        ...siblingAnswerFormatCommands({
          operatorId: candidate.spec.operator_id,
          spec: candidate.spec,
          choice,
          upstream,
          sourceNodeId: contextualDiscovery.sourceNodeId,
          sourceOperatorId: nodesRef.current.find(
            (node) => node.id === contextualDiscovery.sourceNodeId,
          )?.data.spec.operator_id,
          sourcePortName:
            contextualDiscovery.sourceEndpoint.kind === "port"
              ? contextualDiscovery.sourceEndpoint.portName
              : undefined,
          newNodeId: id,
          document: authoredDocumentRef.current,
        }),
      ]);
      canvasSelection.selectOnly({ nodeIds: [id] });
      closeContextualDiscovery();
      clearRunError();
    },
    [
      activeCardLayer.nodes,
      activeCardLayer.edges,
      applyAuthoringCommands,
      canvasSelection,
      canAuthor,
      authoredDocumentRef,
      chooseProvider,
      clearRunError,
      closeContextualDiscovery,
      connectFromWireDrop,
      contextualDiscovery,
      edgesRef,
      graphAtPoint,
      nodesRef,
      registry,
      setRunError,
    ],
  );

  const activeContextualDiscovery =
    canAuthor && contextualDiscovery?.graphId === openGraphId
      ? contextualDiscovery
      : null;

  const activeServicePort =
    activeContextualDiscovery?.trigger === "port_prompt" &&
    activeContextualDiscovery.sourceEndpoint.kind === "port"
      ? {
          cardId: activeContextualDiscovery.sourceNodeId,
          portId: activeContextualDiscovery.sourceEndpoint.portName,
        }
      : null;

  return {
    handleConnectionDrop,
    pickDiscoveryValue,
    handleArtifactCardConnectionDrop,
    confirmContextualDiscovery,
    activeContextualDiscovery,
    activeServicePort,
  };
}
