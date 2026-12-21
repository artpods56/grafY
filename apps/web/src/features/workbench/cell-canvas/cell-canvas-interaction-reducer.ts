import {
  nearestFreeRect,
  skeletonFitsOnCanvas,
  skeletonOriginForDrop,
  skeletonRectForDrop,
  type DiscoveryDirection,
} from "./discovery-slot";
import type { EffectReducer, ExecEffect } from "@/lib/state/effect-reducer";
import { artifactTypeColor } from "@/features/workbench/config-ui/nodes.css";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  artifactCardItemCount,
  findArtifactMergeTarget,
  findSpreadInsertTarget,
  type CanMergeArtifactCards,
  type OpenSequenceSpreadLayout,
  type SpreadInsertTarget,
} from "./cell-artifact-stacking";
import { plugRowOffset } from "./cell-card-geometry";
import type {
  CellCardSurfaceData,
  CellConnectDropEmptyEvent,
  CellMarqueeRect,
  CellResizeCommit,
  CellResizeEdge,
} from "./cell-contracts";
import { detectCellDockedJoins, seamPipePoints } from "./cell-docking";
import type { StagePipe, StageWell } from "./cell-glass-stage";
import {
  isAnnotationCard,
  isLegacySection,
  straddlesSectionEdge,
  withSectionMembers,
} from "./section-containment";
import {
  computeCellResize,
  limitResizeToFreeCells,
  createGroupDragSession,
  partitionSceneForMovingCards,
  rectsOverlap,
  resolveNonOverlappingDelta,
  movedCardsForDrag,
  updateGroupDragSession,
  type GroupDragSession,
} from "./cell-group-drag";
import {
  CELL_PIPE_STUB_MIN,
  CELL_SIZE,
  PUNCHED_PORT_INSET,
  cellPortKey,
  cellToWorldOrigin,
  portAnchorCenter,
  portWorldCenter,
  punchedPipePoints,
  punchedPortCardCentre,
  type CellCardModel,
  type CellPipePaths,
  type CellCoord,
  type CellDir,
  type CellGraph,
  type CellPipeModel,
  type CellPort,
  type CellRect,
  type CellRoutingOptions,
  type CellRoutingResult,
  type WorldPoint,
} from "./cell-model";
import { routeCellGraph } from "./cell-router";
import { cardsInMarqueeRect, pipesInMarqueeRect } from "./cell-store";
import {
  MORPH_DURATION_MS,
  anchorPipeEndpoints,
  createCardSettle,
  morphPipePoints,
  retargetCardSettle,
  snapCellWithHysteresis,
  stepCardSettle,
  type CardSettleState,
} from "./cell-transitions";

/** Screen pixels a pointer travels before a press on a card becomes a drag. */
export const DRAG_THRESHOLD_PX = 3;
/**
 * Screen pixels a finger travels on the background or a card's plate before
 * the press stops being a tap and pans the canvas. A fingertip wobbles more
 * than a mouse, so this is wider than {@link DRAG_THRESHOLD_PX}.
 */
export const TOUCH_SLOP_PX = 8;
/**
 * The menu trigger opens after a stationary hold of this duration. Releasing
 * a long press leaves the selection to the menu.
 */
export const TOUCH_LONG_PRESS_MS = 500;
/** How close, in CSS pixels, the cursor must come to a port to wire to it. */
export const WIRE_SNAP_RADIUS = 22;

export interface CellCardMove {
  cardId: string;
  col: number;
  row: number;
}

export interface CellConnectionEnds {
  sourceCardId: string;
  sourcePortId: string;
  targetCardId: string;
  targetPortId: string;
}

export interface DragGhostBox {
  cardId: string;
  col: number;
  row: number;
  widthCells: number;
  heightCells: number;
}

export interface DragFrameState {
  anchorCardId: string;
  snappedDelta: CellCoord;
  visualOffset: WorldPoint;
  showGhostCells: boolean;
  ghostBoxes: readonly DragGhostBox[];
  movingPipes: readonly StagePipe[];
  movingWells: readonly StageWell[];
}

export interface GraphIndex {
  cardsById: ReadonlyMap<string, CellCardModel>;
  portsByCardId: ReadonlyMap<string, ReadonlyMap<string, CellPort>>;
  connectedPortIdsByCardId: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface RestingScene {
  pipes: readonly StagePipe[];
  wells: readonly StageWell[];
  /** Keys of the wells the resting scene draws. */
  wellKeys: ReadonlySet<string>;
  /** Pipes attached to the moving card group, which the moving scene draws. */
  attachedPipeIds: ReadonlySet<string>;
}

export interface PipeMotion {
  id: string;
  sourceCardId: string;
  targetCardId: string;
  sourcePortId: string;
  targetPortId: string;
  color: string;
  sequence: boolean;
  disabled: boolean;
  fromPoints: WorldPoint[];
  toPoints: WorldPoint[];
  currentPoints: WorldPoint[];
  sourceExit: CellDir;
  targetExit: CellDir;
  depth: number;
  morphStartMs: number;
  morphing: boolean;
  /** True when the pipe crosses the seam at the current cell delta. */
  atSeam: boolean;
}

export interface WireTarget {
  cardId: string;
  port: CellPort;
  centre: WorldPoint;
}

export interface WiringState {
  fromCardId: string;
  fromPort: CellPort;
  cursor: WorldPoint;
  target: WireTarget | null;
  ghost: WireGhost | null;
}

/**
 * The card a wire released over empty canvas would place. It moves as a
 * dragged card does: its cell is sticky past each half-way line, and the drawn
 * card glides into that cell on the settle spring.
 */
export interface WireGhost {
  /** The cursor's cell, which the drawn card follows even over a card. */
  readonly slot: CellRect;
  /**
   * The free cell nearest `slot`, where a release places the card: the
   * landing outline a dragged card shows when another card is in the way.
   */
  readonly landing: CellRect;
  /** The drawn card's top-left on its way into `slot`. */
  readonly settle: CardSettleState;
}

/** The open sequence a drag consults for insert hits and occupied space. */
export interface OpenSpreadSnapshot {
  readonly card: CellCardModel;
  readonly layout: OpenSequenceSpreadLayout;
  readonly windowStart: number;
  readonly itemCount: number;
}

export interface PickupDocking {
  readonly seamPipeIds: ReadonlySet<string>;
  readonly routablePipes: readonly CellPipeModel[];
}

/** A card sliding under a stack it just joined. The shell plays the tuck. */
export interface StackTuckJoin {
  readonly card: CellCardModel;
  readonly from: WorldPoint;
  readonly target: CellCardModel;
  readonly slot: number;
  readonly surface: CellCardSurfaceData | undefined;
}

export interface DragFrameSource {
  readonly anchorCardId: string;
  readonly session: GroupDragSession;
  readonly cellSettle: CardSettleState;
  readonly landingDelta: CellCoord;
  readonly pointerReleased: boolean;
  readonly restingWellKeys: ReadonlySet<string>;
  readonly pipes: readonly PipeMotion[];
  readonly punched: boolean;
}

interface DraggingCardsPhase {
  readonly animate: boolean;
  readonly kind: "draggingCards";
  readonly pointerId: number;
  /** A finger drags from the card's header; a second finger turns it into a pinch. */
  readonly touch: boolean;
  /** When the press began, to tell a finger's tap from its long press. */
  readonly pressedAt: number;
  readonly anchorCardId: string;
  readonly startClient: WorldPoint;
  readonly lastClient: WorldPoint;
  readonly movedBeyondClick: boolean;
  readonly pointerReleased: boolean;
  readonly shiftPressed: boolean;
  readonly wasSelectedBefore: boolean;
  /** Only annotations move: nothing to collide with, nothing to wire. */
  readonly annotationsOnly: boolean;
  readonly originWorld: WorldPoint;
  readonly session: GroupDragSession;
  readonly cellSettle: CardSettleState;
  readonly landingDelta: CellCoord;
  readonly attachedPipeIds: ReadonlySet<string>;
  readonly restingWellKeys: ReadonlySet<string>;
  readonly pipes: readonly PipeMotion[];
  readonly punched: boolean;
  readonly graphAtPickup: CellGraph;
  readonly surfacesAtPickup: Readonly<Record<string, CellCardSurfaceData>>;
  readonly indexAtPickup: GraphIndex;
  readonly routingAtPickup: CellRoutingOptions;
  readonly dockingAtPickup: PickupDocking;
  readonly layoutAtPickup: CellRoutingResult;
  readonly foregroundAtPickup: readonly CellCardModel[];
  readonly spreadCardIdAtPickup: string | null;
  readonly openSpread: OpenSpreadSnapshot | null;
  readonly mergeable: boolean;
  readonly mergeTargetId: string | null;
  readonly mergeItemCount: number;
  readonly spreadInsert: SpreadInsertTarget | null;
  readonly canMergeArtifactCards: CanMergeArtifactCards | null;
  readonly hasMergeCallback: boolean;
  readonly hasInsertCallback: boolean;
}

/** The canvas viewport, as `useCellViewport` holds it. */
export interface CellViewportSnapshot {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface TouchPoint {
  readonly pointerId: number;
  readonly client: WorldPoint;
}

interface PinchingPhase {
  readonly kind: "pinching";
  readonly a: TouchPoint;
  readonly b: TouchPoint;
  /** Container's client-space top-left when the pinch began. */
  readonly origin: WorldPoint;
  readonly startDistance: number;
  readonly startZoom: number;
  /** World point under the fingers' midpoint when the pinch began. */
  readonly anchorWorld: WorldPoint;
  readonly minZoom: number;
  readonly maxZoom: number;
}

export type CellCanvasGesturePhase =
  | { readonly kind: "idle" }
  | {
      readonly kind: "panning";
      readonly pointerId: number;
      readonly lastClient: WorldPoint;
      /** A finger pan keeps the selection and can grow into a pinch. */
      readonly touch: boolean;
    }
  | {
      /**
       * A finger is down on the background or a card's inert plate and has
       * not yet travelled {@link TOUCH_SLOP_PX}: lifting it is a tap, moving
       * it pans.
       */
      readonly kind: "touchPress";
      readonly pointerId: number;
      readonly cardId: string | null;
      readonly startClient: WorldPoint;
      readonly lastClient: WorldPoint;
      readonly pressedAt: number;
    }
  | PinchingPhase
  | {
      readonly kind: "backgroundPress" | "marquee";
      readonly startClient: WorldPoint;
      readonly pointerId: number;
      readonly start: WorldPoint;
      readonly current: WorldPoint;
      readonly baseline: CellSelectionIds;
      readonly preview: CellSelectionIds;
    }
  | DraggingCardsPhase
  | {
      readonly kind: "resizingCard";
      readonly cardSnapshot: CellCardModel;
      readonly blocked: CellResizeEdge | null;
      readonly edge: CellResizeEdge;
      readonly startWorld: WorldPoint;
      readonly preview: CellResizeCommit;
    }
  | {
      readonly kind: "connectingPipe";
      readonly pointerId: number;
      readonly fromCardId: string;
      readonly fromPort: CellPort;
      readonly cursor: WorldPoint;
      readonly target: WireTarget | null;
      /** Over empty canvas, the card a release would place. */
      readonly ghost: WireGhost | null;
      /** A touch can open the chooser until it first crosses the tap slop. */
      readonly touchStartClient: WorldPoint | null;
      /** Cleared once the pointer crosses the drag threshold. */
      readonly pendingStartClient: WorldPoint | null;
    };

/** Card and pipe ids, as a selection effect carries them. */
export interface CellSelectionIds {
  readonly cardIds: readonly string[];
  readonly pipeIds: readonly string[];
}

export interface CellCanvasInteractionState {
  readonly phase: CellCanvasGesturePhase;
  /**
   * Space is held: a primary press pans instead of drawing a marquee, as
   * the Hand tool does. Independent of the phase: a pan it started keeps
   * going after Space is let go.
   */
  readonly spaceHeld: boolean;
  readonly dragFrame: DragFrameState | null;
  readonly lastConnectDropEmpty: CellConnectDropEmptyEvent | null;
  readonly rerouteCount: number;
}

/**
 * A finger landing on the background (`cardId: null`) or on a card's plate.
 * The first finger starts a press; a second one during a finger press, pan,
 * or header drag starts a pinch.
 */
export interface CellTouchDownAction {
  readonly kind: "touchDown";
  readonly pointerId: number;
  readonly isPrimary: boolean;
  readonly clientPoint: WorldPoint;
  readonly cardId: string | null;
  readonly now: number;
  readonly viewport: CellViewportSnapshot;
  /** Container's client-space top-left. */
  readonly origin: WorldPoint;
  readonly minZoom: number;
  readonly maxZoom: number;
}

/**
 * A mouse or pen press the canvas root sees: on the background, or anywhere
 * while the pan cover is up (Space held, the Hand tool). A finger goes
 * through {@link CellTouchDownAction} instead.
 *
 * The middle and right buttons, the Hand tool and a held Space pan; a plain
 * primary press draws a marquee that replaces the selection, a Shift one adds
 * to it. A right press that does not move still opens the canvas menu: the
 * shell's menu trigger answers its release, beside this pan.
 */
export interface CellCanvasPressAction {
  readonly kind: "canvasPress";
  readonly pointerId: number;
  /** `PointerEvent.button`: 0 primary, 1 middle, 2 right. Others are ignored. */
  readonly button: number;
  readonly shiftKey: boolean;
  readonly handTool: boolean;
  readonly clientPoint: WorldPoint;
  readonly worldPoint: WorldPoint;
  readonly toggleKey: boolean;
  readonly held: CellSelectionIds;
}

export type CellCanvasInteractionAction =
  | CellTouchDownAction
  | CellCanvasPressAction
  | { readonly kind: "spaceDown" }
  | { readonly kind: "spaceUp" }
  | {
      readonly kind: "panMove";
      readonly pointerId: number;
      readonly clientPoint: WorldPoint;
    }
  | { readonly kind: "panEnd"; readonly pointerId: number }
  | {
      readonly kind: "touchPressMove";
      readonly pointerId: number;
      readonly clientPoint: WorldPoint;
    }
  | {
      readonly kind: "touchPressEnd";
      readonly pointerId: number;
      readonly isCancel: boolean;
      readonly now: number;
    }
  | {
      readonly kind: "pinchMove";
      readonly pointerId: number;
      readonly clientPoint: WorldPoint;
    }
  | {
      readonly kind: "pinchEnd";
      readonly pointerId: number;
      readonly isCancel: boolean;
    }
  | {
      readonly kind: "marqueeMove";
      readonly pointerId: number;
      readonly worldPoint: WorldPoint;
      readonly clientPoint: WorldPoint;
      readonly shiftKey: boolean;
      readonly toggleKey: boolean;
      readonly altKey: boolean;
      readonly cards: readonly CellCardModel[];
      readonly routedPipes: CellPipePaths;
    }
  | { readonly kind: "marqueeEnd"; readonly pointerId: number }
  | {
      readonly kind: "cardPointerDown";
      readonly animate?: boolean;
      readonly cardId: string;
      readonly pointerId: number;
      readonly clientPoint: WorldPoint;
      readonly worldPoint: WorldPoint;
      readonly shiftKey: boolean;
      /** The press is a finger on the card's header. */
      readonly touch?: boolean;
      /** When the press began; read only for a finger. */
      readonly now?: number;
      /**
       * Set when the press is a finger: if another finger already pans or
       * drags, this press is the second finger of a pinch instead.
       */
      readonly asSecondFinger?: CellTouchDownAction;
      readonly wasSelectedBefore: boolean;
      readonly selectedCardIds: ReadonlySet<string>;
      readonly editable: boolean;
      readonly graph: CellGraph;
      readonly surfaces: Readonly<Record<string, CellCardSurfaceData>>;
      readonly index: GraphIndex;
      readonly routing: CellRoutingOptions;
      readonly docking: PickupDocking;
      readonly layout: CellRoutingResult;
      readonly punched: boolean;
      readonly openSpread: OpenSpreadSnapshot | null;
      readonly canMergeArtifactCards: CanMergeArtifactCards | null;
      readonly hasMergeCallback: boolean;
      readonly hasInsertCallback: boolean;
    }
  | {
      readonly kind: "dragMove";
      readonly zoom?: number;
      readonly precision?: boolean;
      readonly pointerId: number;
      readonly clientPoint: WorldPoint;
      readonly worldPoint: WorldPoint;
      readonly now: number;
      readonly openSpread: OpenSpreadSnapshot | null;
      readonly canMergeArtifactCards?: CanMergeArtifactCards | null;
    }
  | {
      readonly kind: "dragUp";
      readonly foreground: readonly CellCardModel[];
      readonly pointerId: number;
      readonly now: number;
    }
  | {
      readonly kind: "dragTick";
      readonly now: number;
      readonly index: GraphIndex;
    }
  | {
      readonly kind: "startResize";
      readonly card: CellCardModel;
      readonly edge: CellResizeEdge;
      readonly startWorld: WorldPoint;
      readonly editable: boolean;
      /**
       * Set when the press is a finger: if another finger already pans or
       * drags, this press is the second finger of a pinch instead.
       */
      readonly asSecondFinger?: CellTouchDownAction;
    }
  | {
      readonly kind: "resizeMove";
      readonly obstacles?: readonly CellCardModel[];
      readonly cardId: string;
      readonly edge: CellResizeEdge;
      readonly worldPoint: WorldPoint;
    }
  | {
      readonly kind: "resizeEnd";
      readonly obstacles?: readonly CellCardModel[];
      readonly cardId: string;
      readonly edge: CellResizeEdge;
      readonly worldPoint: WorldPoint;
    }
  | {
      readonly kind: "startConnect";
      readonly clientPoint: WorldPoint;
      readonly pointerId: number;
      readonly fromCardId: string;
      readonly fromPort: CellPort;
      readonly cursor: WorldPoint;
      readonly cards: readonly CellCardModel[];
      readonly surfaces: Readonly<Record<string, CellCardSurfaceData>>;
      readonly punched: boolean;
      /**
       * Set when the press is a finger: if another finger already pans or
       * drags, this press is the second finger of a pinch instead. A finger
       * that lifts without travelling taps the port instead of wiring it.
       */
      readonly asSecondFinger?: CellTouchDownAction;
    }
  | {
      readonly kind: "connectMove";
      readonly clientPoint: WorldPoint;
      readonly animate?: boolean;
      readonly zoom?: number;
      readonly pointerId: number;
      readonly cursor: WorldPoint;
      readonly now: number;
      readonly cards: readonly CellCardModel[];
      readonly surfaces: Readonly<Record<string, CellCardSurfaceData>>;
      readonly punched: boolean;
      readonly canConnect?: (candidate: CellConnectionEnds) => boolean;
    }
  | {
      readonly kind: "connectEnd";
      readonly cards: readonly CellCardModel[];
      readonly surfaces: Readonly<Record<string, CellCardSurfaceData>>;
      readonly punched: boolean;
      readonly pointerId: number;
      readonly clientPoint: WorldPoint;
      readonly isCancel: boolean;
    }
  | { readonly kind: "cancelGesture" };

export type CellCanvasInteractionEffect =
  | {
      readonly kind: "attachWindowGesture";
      readonly gesture: "pan" | "marquee" | "drag" | "connect" | "touchPress";
      readonly pointerId: number;
    }
  | {
      readonly kind: "attachWindowGesture";
      readonly gesture: "pinch";
      readonly pointerIds: readonly [number, number];
    }
  | { readonly kind: "detachWindowGesture" }
  | { readonly kind: "scheduleDragFrame" }
  | { readonly kind: "cancelDragFrame" }
  | { readonly kind: "panViewportBy"; readonly dx: number; readonly dy: number }
  | { readonly kind: "setViewport"; readonly viewport: CellViewportSnapshot }
  | { readonly kind: "setStoreMarquee"; readonly rect: CellMarqueeRect }
  | { readonly kind: "previewSelection"; readonly selection: CellSelectionIds }
  | {
      readonly kind: "finishMarquee";
      /** On cancellation, restore the current committed selection. */
      readonly selection: CellSelectionIds | null;
    }
  | { readonly kind: "commitSelection"; readonly selection: CellSelectionIds }
  | { readonly kind: "toggleCardSelection"; readonly cardId: string }
  | { readonly kind: "clearSelection" }
  | { readonly kind: "invokePaneClick" }
  | {
      readonly kind: "setStoreDraggingCards";
      readonly cardIds: readonly string[];
    }
  | {
      readonly kind: "notifyDragProgress";
      readonly moves: readonly CellCardMove[] | null;
    }
  | {
      readonly kind: "commitMoveCards";
      readonly moves: readonly CellCardMove[];
    }
  | {
      readonly kind: "setMergeTarget";
      readonly target: {
        readonly cardId: string;
        readonly itemCount: number;
      } | null;
    }
  | {
      readonly kind: "setSpreadInsertTarget";
      readonly target: SpreadInsertTarget | null;
    }
  | {
      readonly kind: "startStackTucks";
      readonly joins: readonly StackTuckJoin[];
    }
  | {
      readonly kind: "commitMergeArtifactCards";
      readonly cardId: string;
      readonly targetCardId: string;
    }
  | {
      readonly kind: "commitInsertArtifactCardIntoSequence";
      readonly cardId: string;
      readonly spreadCardId: string;
      readonly insertIndex: number;
    }
  | { readonly kind: "setStoreResizingCard"; readonly cardId: string | null }
  | { readonly kind: "commitResizeCard"; readonly commit: CellResizeCommit }
  | { readonly kind: "setStoreActivePortKey"; readonly key: string | null }
  | { readonly kind: "commitConnect"; readonly ends: CellConnectionEnds }
  | {
      /** A finger tapped a port: offer its pipes by name. */
      readonly kind: "openPortChooser";
      readonly cardId: string;
      /** The tapped port, as `cellPortKey` names it. */
      readonly portKey: string;
    }
  | {
      readonly kind: "notifyConnectDropEmpty";
      readonly event: CellConnectDropEmptyEvent;
    };

type Exec = ExecEffect<CellCanvasInteractionEffect>;
type State = CellCanvasInteractionState;

const IDLE_PHASE: CellCanvasGesturePhase = { kind: "idle" };

export function createInitialCellCanvasInteractionState(): CellCanvasInteractionState {
  return {
    phase: IDLE_PHASE,
    spaceHeld: false,
    dragFrame: null,
    lastConnectDropEmpty: null,
    rerouteCount: 0,
  };
}

interface PortRef {
  card: CellCardModel;
  port: CellPort;
}

export function resolvePortColor(
  artifactTypeId: string,
  port?: CellPort,
): string {
  if (port?.kind === "service") return tokens.colorAccent;
  return artifactTypeColor(artifactTypeId, tokens.colorMuted);
}

export function portColor(port: CellPort): string {
  return resolvePortColor(port.artifactTypeId, port);
}

export function wellKey(
  cardId: string,
  direction: CellPort["direction"],
  portId: string,
): string {
  return `${cardId}:${cellPortKey(direction, portId)}`;
}

/** Every port a pipe can land on: the card's own and its added plugs. */
export function allCardPorts(
  card: CellCardModel,
  surface: CellCardSurfaceData | undefined,
): readonly CellPort[] {
  if (surface?.kind !== "operator" || !surface.instancePlugGroups?.length) {
    return card.ports;
  }
  const listed = new Set(card.ports.map((port) => port.id));
  const extra: CellPort[] = [];
  for (const group of surface.instancePlugGroups) {
    group.plugs.forEach((plug, index) => {
      const compositeId = `${group.portName}::${plug.plugId}`;
      if (listed.has(plug.plugId) || listed.has(compositeId)) return;
      extra.push({
        id: compositeId,
        name: plug.label,
        direction: "input",
        rowOffset: plugRowOffset(group, index),
        artifactTypeId: group.artifactTypeId,
        shape: group.shape,
      });
    });
  }
  return extra.length > 0 ? [...card.ports, ...extra] : card.ports;
}

export function indexGraph(
  graph: CellGraph,
  surfaceById: Readonly<Record<string, CellCardSurfaceData>>,
): GraphIndex {
  const cardsById = new Map<string, CellCardModel>();
  const portsByCardId = new Map<string, Map<string, CellPort>>();
  for (const card of graph.cards) {
    cardsById.set(card.id, card);
    const ports = allCardPorts(card, surfaceById[card.id]);
    portsByCardId.set(
      card.id,
      new Map(
        ports.map((port) => [cellPortKey(port.direction, port.id), port]),
      ),
    );
  }
  // Keyed by `cellPortKey`: an input and an output may share a bare id.
  const connected = new Map<string, Set<string>>();
  const mark = (cardId: string, key: string) => {
    const ids = connected.get(cardId) ?? new Set<string>();
    ids.add(key);
    connected.set(cardId, ids);
  };
  for (const pipe of graph.pipes) {
    mark(pipe.sourceCardId, cellPortKey("output", pipe.sourcePortId));
    mark(pipe.targetCardId, cellPortKey("input", pipe.targetPortId));
  }
  return { cardsById, portsByCardId, connectedPortIdsByCardId: connected };
}

function findPort(
  index: GraphIndex,
  cardId: string,
  portId: string,
  direction: CellPort["direction"],
): PortRef | null {
  const card = index.cardsById.get(cardId);
  const port = index.portsByCardId
    .get(cardId)
    ?.get(cellPortKey(direction, portId));
  return card && port ? { card, port } : null;
}

/** Adds the port's well unless one is already bored there: one per port. */
function addWell(
  wells: StageWell[],
  keys: Set<string>,
  skip: ReadonlySet<string> | null,
  ref: PortRef,
  centre: WorldPoint,
  exit: CellDir,
  pipeColorValue: string,
  pipeTwin: boolean,
): void {
  const key = wellKey(ref.card.id, ref.port.direction, ref.port.id);
  if (keys.has(key) || skip?.has(key)) return;
  keys.add(key);
  wells.push({
    key,
    centre,
    exit,
    pipeColor: pipeColorValue,
    portColor: portColor(ref.port),
    portSequence: ref.port.shape === "many",
    pipeTwin,
  });
}

export function restingScene(
  graph: CellGraph,
  index: GraphIndex,
  layout: CellRoutingResult,
  seamPipeIds: ReadonlySet<string>,
  movingCardIds: ReadonlySet<string>,
  punched: boolean,
): RestingScene {
  const partition = partitionSceneForMovingCards(graph, movingCardIds);
  const pipes: StagePipe[] = [];
  const wells: StageWell[] = [];
  const wellKeys = new Set<string>();
  for (const pipe of partition.restingPipes) {
    const atSeam = seamPipeIds.has(pipe.id);
    if (atSeam && !punched) continue;
    const routed = layout.pipes.get(pipe.id);
    const source = findPort(
      index,
      pipe.sourceCardId,
      pipe.sourcePortId,
      "output",
    );
    const target = findPort(
      index,
      pipe.targetCardId,
      pipe.targetPortId,
      "input",
    );
    if (!source || !target) continue;
    const color = portColor(source.port);
    const sequence = source.port.shape === "many";
    const disabled = pipe.enabled === false || pipe.incompatible === true;
    if (!routed) continue;
    pipes.push({
      id: pipe.id,
      points:
        punched && !atSeam
          ? punchedPipePoints(
              routed.points,
              portAnchorCenter(source.card, source.port, true),
              portAnchorCenter(target.card, target.port, true),
            )
          : routed.points,
      color,
      sequence,
      depth: routed.depth,
      disabled,
    });
    addWell(
      wells,
      wellKeys,
      null,
      source,
      portWorldCenter(source.card, source.port),
      routed.sourceExit,
      color,
      sequence,
    );
    addWell(
      wells,
      wellKeys,
      null,
      target,
      portWorldCenter(target.card, target.port),
      routed.targetExit,
      color,
      sequence,
    );
  }
  return {
    pipes,
    wells,
    wellKeys,
    attachedPipeIds: partition.attachedPipeIds,
  };
}

function livePortCentre(
  drag: DragFrameSource,
  ref: PortRef,
  offset: WorldPoint,
  punched: boolean,
): WorldPoint {
  return drag.session.movingCardIds.has(ref.card.id)
    ? portAnchorCenter(ref.card, ref.port, punched, offset)
    : portAnchorCenter(ref.card, ref.port, punched);
}

/** Before a full gutter opens, the two outside cells still cross. */
function hasNarrowSideGap(
  source: PortRef,
  sourceWell: WorldPoint,
  target: PortRef,
  targetWell: WorldPoint,
): boolean {
  const gap = targetWell.x - sourceWell.x - 2 * PUNCHED_PORT_INSET;
  if (gap < 0 || gap >= CELL_SIZE) return false;
  const sourceTop =
    sourceWell.y - punchedPortCardCentre(source.card, source.port).y;
  const targetTop =
    targetWell.y - punchedPortCardCentre(target.card, target.port).y;
  return (
    sourceTop < targetTop + target.card.heightCells * CELL_SIZE &&
    targetTop < sourceTop + source.card.heightCells * CELL_SIZE
  );
}

/** Steps every attached pipe to `now` and draws the moving scene. */
export function buildDragFrame(
  drag: DragFrameSource,
  index: GraphIndex,
  now: number,
): { readonly frame: DragFrameState; readonly pipes: readonly PipeMotion[] } {
  const visualOrigin = drag.cellSettle.current;
  const anchorInitial = drag.session.anchorInitialCell;
  const visualOffset = {
    x: visualOrigin.x - anchorInitial.col * CELL_SIZE,
    y: visualOrigin.y - anchorInitial.row * CELL_SIZE,
  };
  const movingPipes: StagePipe[] = [];
  const movingWells: StageWell[] = [];
  const drawnWellKeys = new Set<string>();
  const pipes: PipeMotion[] = [];

  for (const motion of drag.pipes) {
    if (motion.atSeam && !drag.punched) {
      pipes.push(motion);
      continue;
    }
    let basePoints = motion.toPoints;
    let morphing = motion.morphing;
    if (motion.morphing) {
      const progress = (now - motion.morphStartMs) / MORPH_DURATION_MS;
      basePoints = morphPipePoints(
        motion.fromPoints,
        motion.toPoints,
        progress,
      );
      morphing = progress < 1;
    }
    const source = findPort(
      index,
      motion.sourceCardId,
      motion.sourcePortId,
      "output",
    );
    const target = findPort(
      index,
      motion.targetCardId,
      motion.targetPortId,
      "input",
    );
    if (!source || !target) {
      pipes.push(
        morphing === motion.morphing ? motion : { ...motion, morphing },
      );
      continue;
    }
    if (drag.punched) {
      const sourceWell = livePortCentre(drag, source, visualOffset, true);
      const targetWell = livePortCentre(drag, target, visualOffset, true);
      if (
        motion.atSeam ||
        hasNarrowSideGap(source, sourceWell, target, targetWell)
      ) {
        pipes.push(
          morphing === motion.morphing ? motion : { ...motion, morphing },
        );
        movingPipes.push({
          id: motion.id,
          points: seamPipePoints(sourceWell, targetWell),
          color: motion.color,
          sequence: motion.sequence,
          depth: 0,
          disabled: motion.disabled,
        });
        continue;
      }
    }
    const sourceCentre = livePortCentre(drag, source, visualOffset, false);
    const targetCentre = livePortCentre(drag, target, visualOffset, false);
    const anchored = anchorPipeEndpoints(
      basePoints,
      sourceCentre,
      motion.sourceExit,
      targetCentre,
      motion.targetExit,
    );
    const nextMotion: PipeMotion =
      morphing === motion.morphing && anchored === motion.currentPoints
        ? motion
        : { ...motion, morphing, currentPoints: anchored };
    pipes.push(nextMotion);
    movingPipes.push({
      id: motion.id,
      points: drag.punched
        ? punchedPipePoints(
            anchored,
            livePortCentre(drag, source, visualOffset, true),
            livePortCentre(drag, target, visualOffset, true),
          )
        : anchored,
      color: motion.color,
      sequence: motion.sequence,
      depth: motion.depth,
      disabled: motion.disabled,
    });
    addWell(
      movingWells,
      drawnWellKeys,
      drag.restingWellKeys,
      source,
      sourceCentre,
      motion.sourceExit,
      motion.color,
      motion.sequence,
    );
    addWell(
      movingWells,
      drawnWellKeys,
      drag.restingWellKeys,
      target,
      targetCentre,
      motion.targetExit,
      motion.color,
      motion.sequence,
    );
  }

  const ghostBoxes: DragGhostBox[] = [];
  if (!drag.pointerReleased) {
    for (const [cardId, initial] of drag.session.initialCells) {
      const card = index.cardsById.get(cardId);
      if (!card) continue;
      ghostBoxes.push({
        cardId,
        col: initial.col + drag.landingDelta.col,
        row: initial.row + drag.landingDelta.row,
        widthCells: card.widthCells,
        heightCells: card.heightCells,
      });
    }
  }

  return {
    frame: {
      anchorCardId: drag.anchorCardId,
      snappedDelta: drag.session.currentDelta,
      visualOffset,
      showGhostCells: !drag.pointerReleased,
      ghostBoxes,
      movingPipes,
      movingWells,
    },
    pipes,
  };
}

export function seedPipeMotions(
  graph: CellGraph,
  index: GraphIndex,
  layout: CellRoutingResult,
  seamPipeIds: ReadonlySet<string>,
  attachedPipeIds: ReadonlySet<string>,
): PipeMotion[] {
  const motions: PipeMotion[] = [];
  for (const pipe of graph.pipes) {
    if (!attachedPipeIds.has(pipe.id)) continue;
    const source = findPort(
      index,
      pipe.sourceCardId,
      pipe.sourcePortId,
      "output",
    );
    const target = findPort(
      index,
      pipe.targetCardId,
      pipe.targetPortId,
      "input",
    );
    if (!source || !target) continue;
    const routed = layout.pipes.get(pipe.id);
    const fallbackPoints = [
      portWorldCenter(source.card, source.port),
      portWorldCenter(target.card, target.port),
    ];
    const points = routed?.points ?? fallbackPoints;
    motions.push({
      id: pipe.id,
      sourceCardId: pipe.sourceCardId,
      targetCardId: pipe.targetCardId,
      sourcePortId: pipe.sourcePortId,
      targetPortId: pipe.targetPortId,
      color: portColor(source.port),
      sequence: source.port.shape === "many",
      disabled: pipe.enabled === false || pipe.incompatible === true,
      fromPoints: points,
      toPoints: points,
      currentPoints: points,
      sourceExit: routed?.sourceExit ?? "right",
      targetExit: routed?.targetExit ?? "left",
      depth: routed?.depth ?? 0,
      morphStartMs: 0,
      morphing: false,
      atSeam: seamPipeIds.has(pipe.id),
    });
  }
  return motions;
}

/**
 * An orthogonal preview from a port: out along its side for at least a stub,
 * across at the halfway line, then on to the end.
 */
export function previewPoints(
  start: WorldPoint,
  side: CellDir,
  end: WorldPoint,
  punched: boolean,
): WorldPoint[] {
  const out = side === "right" ? 1 : -1;
  const ahead = (end.x - start.x) * out;
  // From a punched hole the stub first runs out from under the card to its
  // gutter cell's centre, then keeps the router's own minimum.
  const stub = punched
    ? PUNCHED_PORT_INSET + CELL_SIZE / 2 + CELL_PIPE_STUB_MIN
    : CELL_PIPE_STUB_MIN;
  if (Math.abs(end.y - start.y) < 0.5 && ahead >= stub) {
    return [start, end];
  }
  const reach = start.x + out * stub;
  const halfway = (start.x + end.x) / 2;
  const x = out > 0 ? Math.max(reach, halfway) : Math.min(reach, halfway);
  return [start, { x, y: start.y }, { x, y: end.y }, end];
}

/**
 * The ports on other cards that a pipe from `fromPort` could join, in card
 * order. The one validity check for wiring: a drag snaps only to one of these,
 * and the port chooser lists exactly these.
 */
export function wireCandidates(
  fromCardId: string,
  fromPort: CellPort,
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
  canConnect: ((candidate: CellConnectionEnds) => boolean) | undefined,
): { card: CellCardModel; port: CellPort; ends: CellConnectionEnds }[] {
  const wanted = fromPort.direction === "output" ? "input" : "output";
  const found: {
    card: CellCardModel;
    port: CellPort;
    ends: CellConnectionEnds;
  }[] = [];
  for (const other of cards) {
    if (other.id === fromCardId) continue;
    for (const candidate of allCardPorts(other, surfaces[other.id])) {
      if (candidate.direction !== wanted) continue;
      const ends = connectionEnds(fromCardId, fromPort, other.id, candidate);
      if (canConnect && !canConnect(ends)) continue;
      found.push({ card: other, port: candidate, ends });
    }
  }
  return found;
}

export function findWireTarget(
  fromCardId: string,
  fromPort: CellPort,
  cursor: WorldPoint,
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
  punched: boolean,
  canConnect: ((candidate: CellConnectionEnds) => boolean) | undefined,
  zoom = 1,
  previous: WireTarget | null = null,
): WireTarget | null {
  let target: WireTarget | null = null;
  let nearest = WIRE_SNAP_RADIUS;
  // Retain a target through small hand tremors, but never by more than
  // a fraction of the space between neighbouring ports.
  const retention = Math.min(3, CELL_SIZE * zoom * 0.15);
  const wanted = fromPort.direction === "output" ? "input" : "output";
  for (const other of cards) {
    if (other.id === fromCardId) continue;
    for (const candidate of allCardPorts(other, surfaces[other.id])) {
      if (candidate.direction !== wanted) continue;
      const centre = portAnchorCenter(other, candidate, punched);
      const retained =
        previous?.cardId === other.id && previous.port.id === candidate.id;
      const distance =
        Math.hypot(centre.x - cursor.x, centre.y - cursor.y) * zoom -
        (retained ? retention : 0);
      if (distance > nearest) continue;

      const ends = connectionEnds(fromCardId, fromPort, other.id, candidate);
      if (canConnect && !canConnect(ends)) continue;
      nearest = distance;
      target = { cardId: other.id, port: candidate, centre };
    }
  }
  return target;
}

function connectionEnds(
  fromCardId: string,
  fromPort: CellPort,
  otherCardId: string,
  otherPort: CellPort,
): CellConnectionEnds {
  const fromOutput = fromPort.direction === "output";
  return {
    sourceCardId: fromOutput ? fromCardId : otherCardId,
    sourcePortId: fromOutput ? fromPort.id : otherPort.id,
    targetCardId: fromOutput ? otherCardId : fromCardId,
    targetPortId: fromOutput ? otherPort.id : fromPort.id,
  };
}

function activePortKey(target: WireTarget | null): string | null {
  return target
    ? wellKey(target.cardId, target.port.direction, target.port.id)
    : null;
}

function sameWireTarget(a: WireTarget | null, b: WireTarget | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.cardId === b.cardId &&
    a.port.id === b.port.id &&
    a.port.direction === b.port.direction &&
    a.centre.x === b.centre.x &&
    a.centre.y === b.centre.y
  );
}

function selectionAfterPress(
  selected: ReadonlySet<string>,
  cardId: string,
  shiftKey: boolean,
  wasSelectedBefore: boolean,
): ReadonlySet<string> {
  if (shiftKey) {
    const next = new Set(selected);
    if (!next.delete(cardId)) next.add(cardId);
    return next;
  }
  if (!wasSelectedBefore) return new Set([cardId]);
  return selected;
}

/**
 * Everything a press on `cardId` moves: the selection it joins, and what each
 * section among them carries.
 */
function effectiveMovingIds(
  selected: ReadonlySet<string>,
  cardId: string,
  cards: readonly CellCardModel[],
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
): ReadonlySet<string> {
  return withSectionMembers(new Set([...selected, cardId]), cards, surfaces);
}

function obstacleForeground(
  foreground: readonly CellCardModel[],
  openSpread: OpenSpreadSnapshot | null,
): readonly CellCardModel[] {
  if (!openSpread) return foreground;
  return foreground.map((card) =>
    card.id === openSpread.card.id
      ? {
          ...card,
          col: openSpread.layout.startCol,
          row: openSpread.layout.row,
          widthCells: openSpread.layout.totalCols,
          heightCells: openSpread.layout.heightCells,
        }
      : card,
  );
}

function movesFrom(phase: DraggingCardsPhase): CellCardMove[] {
  const moves: CellCardMove[] = [];
  for (const [cardId, initial] of phase.session.initialCells) {
    moves.push({
      cardId,
      col: initial.col + phase.landingDelta.col,
      row: initial.row + phase.landingDelta.row,
    });
  }
  return moves;
}

function resolveLanding(
  phase: DraggingCardsPhase,
  delta: CellCoord,
): CellCoord {
  if (phase.annotationsOnly) return delta;
  // Only legacy sections constrain a landing. Crossing a named graph's
  // outline has no effect on the drop position or on membership.
  const sections = phase.graphAtPickup.cards.filter(
    (card) =>
      isLegacySection(card.id, phase.surfacesAtPickup) &&
      !phase.session.movingCardIds.has(card.id),
  );
  return resolveNonOverlappingDelta(
    obstacleForeground(phase.foregroundAtPickup, phase.openSpread),
    phase.session.movingCardIds,
    delta,
    undefined,
    sections.length
      ? (shifted) => !straddlesSectionEdge(shifted, sections)
      : undefined,
  );
}

function sameSpreadInsert(
  current: SpreadInsertTarget | null,
  next: SpreadInsertTarget,
): boolean {
  return (
    current?.spreadCardId === next.spreadCardId &&
    current.slot === next.slot &&
    current.insertIndex === next.insertIndex
  );
}

function cancelDrag(
  state: State,
  phase: DraggingCardsPhase,
  exec: Exec,
): State {
  exec({ kind: "detachWindowGesture" });
  exec({ kind: "cancelDragFrame" });
  if (phase.spreadInsert) {
    exec({ kind: "setSpreadInsertTarget", target: null });
  }
  if (phase.mergeTargetId !== null) {
    exec({ kind: "setMergeTarget", target: null });
  }
  if (phase.movedBeyondClick) {
    exec({ kind: "notifyDragProgress", moves: null });
    exec({ kind: "setStoreDraggingCards", cardIds: [] });
  }
  return { ...state, phase: IDLE_PHASE, dragFrame: null };
}

/** Drops the active gesture and emits its cleanup before the next one starts. */
function cancelActive(state: State, exec: Exec): State {
  switch (state.phase.kind) {
    case "idle":
      return state;
    case "panning":
    case "touchPress":
    case "pinching":
      exec({ kind: "detachWindowGesture" });
      return { ...state, phase: IDLE_PHASE };
    case "backgroundPress":
    case "marquee":
      exec({ kind: "detachWindowGesture" });
      exec({ kind: "finishMarquee", selection: null });
      return { ...state, phase: IDLE_PHASE };
    case "draggingCards":
      return state.phase.pointerReleased
        ? finishDrag(state, exec)
        : cancelDrag(state, state.phase, exec);
    case "resizingCard":
      exec({ kind: "setStoreResizingCard", cardId: null });
      return { ...state, phase: IDLE_PHASE };
    case "connectingPipe":
      exec({ kind: "detachWindowGesture" });
      exec({ kind: "setStoreActivePortKey", key: null });
      return { ...state, phase: IDLE_PHASE };
    default: {
      const exhaustive: never = state.phase;
      return exhaustive;
    }
  }
}

const NOTHING_HELD: CellSelectionIds = { cardIds: [], pipeIds: [] };

function onCanvasPress(
  state: State,
  action: CellCanvasPressAction,
  exec: Exec,
): State {
  const pans =
    action.button === 1 ||
    action.button === 2 ||
    (action.button === 0 && (action.handTool || state.spaceHeld));
  if (pans) return startPan(state, action.pointerId, action.clientPoint, exec);
  if (action.button !== 0) return state;
  return startMarquee(state, action, exec);
}

/** Panning only moves the camera: what is held stays held. */
function startPan(
  state: State,
  pointerId: number,
  clientPoint: WorldPoint,
  exec: Exec,
): State {
  const base = cancelActive(state, exec);
  exec({ kind: "attachWindowGesture", gesture: "pan", pointerId });
  return {
    ...base,
    phase: {
      kind: "panning",
      pointerId,
      lastClient: clientPoint,
      touch: false,
    },
  };
}

function onPanMove(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "panMove" }>,
  exec: Exec,
): State {
  if (
    state.phase.kind !== "panning" ||
    state.phase.pointerId !== action.pointerId
  ) {
    return state;
  }
  const dx = action.clientPoint.x - state.phase.lastClient.x;
  const dy = action.clientPoint.y - state.phase.lastClient.y;
  if (dx === 0 && dy === 0) return state;
  exec({ kind: "panViewportBy", dx, dy });
  return {
    ...state,
    phase: { ...state.phase, lastClient: action.clientPoint },
  };
}

function onPanEnd(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "panEnd" }>,
  exec: Exec,
): State {
  if (
    state.phase.kind !== "panning" ||
    state.phase.pointerId !== action.pointerId
  ) {
    return state;
  }
  exec({ kind: "detachWindowGesture" });
  return { ...state, phase: IDLE_PHASE };
}

/** A press on empty canvas: it lets go of what is held unless Shift adds to it. */
function startMarquee(
  state: State,
  action: CellCanvasPressAction,
  exec: Exec,
): State {
  const base = cancelActive(state, exec);
  const preview =
    action.shiftKey || action.toggleKey ? action.held : NOTHING_HELD;
  exec({ kind: "invokePaneClick" });
  exec({
    kind: "attachWindowGesture",
    gesture: "marquee",
    pointerId: action.pointerId,
  });
  return {
    ...base,
    phase: {
      kind: "backgroundPress",
      startClient: action.clientPoint,
      pointerId: action.pointerId,
      start: action.worldPoint,
      current: action.worldPoint,
      baseline: action.held,
      preview,
    },
  };
}

function onMarqueeMove(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "marqueeMove" }>,
  exec: Exec,
): State {
  if (
    (state.phase.kind !== "marquee" &&
      state.phase.kind !== "backgroundPress") ||
    state.phase.pointerId !== action.pointerId
  ) {
    return state;
  }
  const { startClient, baseline } = state.phase;
  if (
    state.phase.kind === "backgroundPress" &&
    Math.hypot(
      action.clientPoint.x - startClient.x,
      action.clientPoint.y - startClient.y,
    ) < DRAG_THRESHOLD_PX
  )
    return state;

  const rect = { start: state.phase.start, current: action.worldPoint };
  const mode = action.altKey ? "contain" : "intersect";
  function select(held: readonly string[], hits: readonly string[]) {
    if (!action.shiftKey && !action.toggleKey) return hits;
    const ids = new Set(held);
    for (const id of hits) {
      if (action.toggleKey && ids.delete(id)) continue;
      ids.add(id);
    }
    return [...ids];
  }
  const preview = {
    cardIds: select(
      baseline.cardIds,
      cardsInMarqueeRect(action.cards, rect, mode),
    ),
    pipeIds: select(
      baseline.pipeIds,
      pipesInMarqueeRect(action.routedPipes, rect, mode),
    ),
  };
  exec({ kind: "setStoreMarquee", rect });
  exec({ kind: "previewSelection", selection: preview });
  return {
    ...state,
    phase: {
      ...state.phase,
      kind: "marquee",
      current: action.worldPoint,
      preview,
    },
  };
}

function onMarqueeEnd(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "marqueeEnd" }>,
  exec: Exec,
): State {
  if (
    (state.phase.kind !== "marquee" &&
      state.phase.kind !== "backgroundPress") ||
    state.phase.pointerId !== action.pointerId
  ) {
    return state;
  }
  exec({ kind: "detachWindowGesture" });
  exec({ kind: "finishMarquee", selection: state.phase.preview });
  return { ...state, phase: IDLE_PHASE };
}

function applyPressSelection(
  action: Extract<CellCanvasInteractionAction, { kind: "cardPointerDown" }>,
  exec: Exec,
): void {
  if (action.shiftKey) {
    exec({ kind: "toggleCardSelection", cardId: action.cardId });
    return;
  }
  if (!action.wasSelectedBefore) {
    exec({
      kind: "commitSelection",
      selection: { cardIds: [action.cardId], pipeIds: [] },
    });
  }
}

function onCardPointerDown(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "cardPointerDown" }>,
  exec: Exec,
): State {
  if (action.asSecondFinger && firstFingerOf(state.phase) !== null) {
    return onTouchDown(state, action.asSecondFinger, exec);
  }
  const base = cancelActive(state, exec);
  const card = action.index.cardsById.get(action.cardId);
  if (!card) return base;
  applyPressSelection(action, exec);
  if (!action.editable) return base;

  const selected = selectionAfterPress(
    action.selectedCardIds,
    action.cardId,
    action.shiftKey,
    action.wasSelectedBefore,
  );
  const movingIds = effectiveMovingIds(
    selected,
    action.cardId,
    action.graph.cards,
    action.surfaces,
  );
  const annotationsOnly = [...movingIds].every((id) =>
    isAnnotationCard(id, action.surfaces),
  );
  const foregroundAtPickup = action.graph.cards.filter(
    (item) => !isAnnotationCard(item.id, action.surfaces),
  );
  const session = createGroupDragSession(
    action.graph.cards,
    movingIds,
    action.cardId,
    action.worldPoint,
  );
  const canMerge = action.canMergeArtifactCards;
  const mergeable =
    movingIds.size === 1 &&
    canMerge !== null &&
    (action.hasMergeCallback || action.hasInsertCallback) &&
    artifactCardItemCount(action.surfaces[action.cardId]) !== null;

  exec({
    kind: "attachWindowGesture",
    gesture: "drag",
    pointerId: action.pointerId,
  });
  const phase: DraggingCardsPhase = {
    animate: action.animate ?? true,
    kind: "draggingCards",
    pointerId: action.pointerId,
    touch: action.touch ?? false,
    pressedAt: action.now ?? 0,
    anchorCardId: action.cardId,
    startClient: action.clientPoint,
    lastClient: action.clientPoint,
    movedBeyondClick: false,
    pointerReleased: false,
    shiftPressed: action.shiftKey,
    wasSelectedBefore: action.wasSelectedBefore,
    annotationsOnly,
    originWorld: cellToWorldOrigin(card.col, card.row),
    session,
    cellSettle: createCardSettle(cellToWorldOrigin(card.col, card.row)),
    landingDelta: { col: 0, row: 0 },
    attachedPipeIds: new Set(),
    restingWellKeys: new Set(),
    pipes: [],
    punched: action.punched,
    graphAtPickup: action.graph,
    surfacesAtPickup: action.surfaces,
    indexAtPickup: action.index,
    routingAtPickup: action.routing,
    dockingAtPickup: action.docking,
    layoutAtPickup: action.layout,
    foregroundAtPickup,
    spreadCardIdAtPickup: action.openSpread?.card.id ?? null,
    openSpread: action.openSpread,
    mergeable,
    mergeTargetId: null,
    mergeItemCount: 0,
    spreadInsert: null,
    canMergeArtifactCards: canMerge,
    hasMergeCallback: action.hasMergeCallback,
    hasInsertCallback: action.hasInsertCallback,
  };
  return { ...base, phase, dragFrame: null };
}

function activateDrag(phase: DraggingCardsPhase): DraggingCardsPhase {
  const cellSettle = createCardSettle(phase.originWorld);
  const landingDelta = resolveLanding(phase, phase.session.currentDelta);
  const split = restingScene(
    phase.graphAtPickup,
    phase.indexAtPickup,
    phase.layoutAtPickup,
    phase.dockingAtPickup.seamPipeIds,
    phase.session.movingCardIds,
    phase.punched,
  );
  return {
    ...phase,
    movedBeyondClick: true,
    cellSettle,
    landingDelta,
    attachedPipeIds: split.attachedPipeIds,
    restingWellKeys: split.wellKeys,
    pipes: seedPipeMotions(
      phase.graphAtPickup,
      phase.indexAtPickup,
      phase.layoutAtPickup,
      phase.dockingAtPickup.seamPipeIds,
      split.attachedPipeIds,
    ),
  };
}

function trackMergeTarget(
  phase: DraggingCardsPhase,
  at: WorldPoint,
  exec: Exec,
  precision = false,
): DraggingCardsPhase {
  if (!phase.mergeable) return phase;
  const canMerge = precision ? null : phase.canMergeArtifactCards;
  const { openSpread, spreadCardIdAtPickup } = phase;
  if (
    openSpread &&
    openSpread.card.id === spreadCardIdAtPickup &&
    openSpread.card.id !== phase.anchorCardId &&
    phase.hasInsertCallback &&
    canMerge?.(phase.anchorCardId, openSpread.card.id)
  ) {
    const hit = findSpreadInsertTarget({
      spreadCardId: openSpread.card.id,
      layout: openSpread.layout,
      windowStart: openSpread.windowStart,
      itemCount: openSpread.itemCount,
      cardWidthCells: openSpread.card.widthCells,
      point: at,
    });
    if (hit) {
      let next = phase;
      if (phase.mergeTargetId !== null) {
        next = { ...next, mergeTargetId: null, mergeItemCount: 0 };
        exec({ kind: "setMergeTarget", target: null });
      }
      if (!sameSpreadInsert(phase.spreadInsert, hit)) {
        next = { ...next, spreadInsert: hit };
        exec({ kind: "setSpreadInsertTarget", target: hit });
      }
      return next;
    }
  }

  let next = phase;
  if (phase.spreadInsert !== null) {
    next = { ...next, spreadInsert: null };
    exec({ kind: "setSpreadInsertTarget", target: null });
  }
  if (!phase.hasMergeCallback || !canMerge) {
    if (next.mergeTargetId === null) return next;
    exec({ kind: "setMergeTarget", target: null });
    return { ...next, mergeTargetId: null, mergeItemCount: 0 };
  }
  const mergeCandidates = spreadCardIdAtPickup
    ? phase.foregroundAtPickup.filter(
        (card) => card.id !== spreadCardIdAtPickup,
      )
    : phase.foregroundAtPickup;
  const found = findArtifactMergeTarget(
    mergeCandidates,
    phase.surfacesAtPickup,
    phase.anchorCardId,
    at,
    canMerge,
  );
  if (found === next.mergeTargetId) return next;
  const itemCount = found
    ? (artifactCardItemCount(phase.surfacesAtPickup[phase.anchorCardId]) ?? 1) +
      (artifactCardItemCount(phase.surfacesAtPickup[found]) ?? 1)
    : 0;
  exec({
    kind: "setMergeTarget",
    target: found ? { cardId: found, itemCount } : null,
  });
  return { ...next, mergeTargetId: found, mergeItemCount: itemCount };
}

function morphPipesToCell(
  phase: DraggingCardsPhase,
  snappedDelta: CellCoord,
  now: number,
): DraggingCardsPhase {
  const anchorTarget = {
    col: phase.session.anchorInitialCell.col + snappedDelta.col,
    row: phase.session.anchorInitialCell.row + snappedDelta.row,
  };
  const target = cellToWorldOrigin(anchorTarget.col, anchorTarget.row);
  const cellSettle = phase.animate
    ? retargetCardSettle(phase.cellSettle, target, now)
    : createCardSettle(target);
  const movedForeground = movedCardsForDrag(
    phase.session,
    phase.graphAtPickup.cards,
  ).filter((card) => !isAnnotationCard(card.id, phase.surfacesAtPickup));
  const movedDocking = detectCellDockedJoins(
    { cards: movedForeground, pipes: phase.graphAtPickup.pipes },
    resolvePortColor,
    { punched: phase.punched },
  );
  const rerouted = routeCellGraph(
    { cards: movedForeground, pipes: movedDocking.routablePipes },
    phase.routingAtPickup,
    phase.attachedPipeIds,
  );
  const pipes = phase.pipes.map((motion) => {
    if (movedDocking.seamPipeIds.has(motion.id)) {
      return { ...motion, atSeam: true, morphing: false };
    }
    const routed = rerouted.pipes.get(motion.id);
    if (!routed) return { ...motion, atSeam: false };
    return {
      ...motion,
      atSeam: false,
      fromPoints: motion.currentPoints,
      toPoints: routed.points,
      sourceExit: routed.sourceExit,
      targetExit: routed.targetExit,
      depth: routed.depth,
      morphStartMs: now,
      // The seam has no gutter route to morph from.
      morphing: phase.animate && (!phase.punched || !motion.atSeam),
    };
  });
  return { ...phase, cellSettle, pipes };
}

function onDragMove(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "dragMove" }>,
  exec: Exec,
): State {
  if (
    state.phase.kind !== "draggingCards" ||
    state.phase.pointerId !== action.pointerId ||
    state.phase.pointerReleased
  ) {
    return state;
  }
  let next: DraggingCardsPhase = state.phase.touch
    ? { ...state.phase, lastClient: action.clientPoint }
    : state.phase;
  let activated = false;
  if (!next.movedBeyondClick) {
    const travelled = Math.hypot(
      action.clientPoint.x - next.startClient.x,
      action.clientPoint.y - next.startClient.y,
    );
    if (travelled < DRAG_THRESHOLD_PX) {
      // Only a finger's resting point matters, for a pinch that may follow.
      return next === state.phase ? state : { ...state, phase: next };
    }
    next = activateDrag(next);
    activated = true;
    exec({ kind: "notifyDragProgress", moves: movesFrom(next) });
  }
  if (action.canMergeArtifactCards !== undefined)
    next = { ...next, canMergeArtifactCards: action.canMergeArtifactCards };
  // Closing a spread frees its former slots even if the pointer stays put.
  const layoutChanged = next.openSpread?.layout !== action.openSpread?.layout;
  next = { ...next, openSpread: action.openSpread };
  next = trackMergeTarget(next, action.worldPoint, exec, action.precision);
  const step = updateGroupDragSession(
    next.session,
    action.worldPoint,
    action.zoom,
    action.precision,
  );
  next = { ...next, session: step.session };
  let rerouteCount = state.rerouteCount;
  if (step.changedCell || layoutChanged) {
    next = { ...next, landingDelta: resolveLanding(next, step.snappedDelta) };
    exec({ kind: "notifyDragProgress", moves: movesFrom(next) });
  }
  if (step.changedCell) {
    next = morphPipesToCell(next, step.snappedDelta, action.now);
    rerouteCount += 1;
  }
  let dragFrame = state.dragFrame;
  if (activated) {
    exec({
      kind: "setStoreDraggingCards",
      cardIds: [...next.session.movingCardIds],
    });
  }
  if (activated || (!next.animate && (step.changedCell || layoutChanged))) {
    const built = buildDragFrame(next, next.indexAtPickup, action.now);
    next = { ...next, pipes: built.pipes };
    dragFrame = built.frame;
  }
  if (next.animate) exec({ kind: "scheduleDragFrame" });
  return { ...state, phase: next, dragFrame, rerouteCount };
}

function finishDrag(state: State, exec: Exec): State {
  exec({ kind: "cancelDragFrame" });
  exec({ kind: "setStoreDraggingCards", cardIds: [] });
  return { ...state, phase: IDLE_PHASE, dragFrame: null };
}

function onDragUp(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "dragUp" }>,
  exec: Exec,
): State {
  if (
    state.phase.kind !== "draggingCards" ||
    state.phase.pointerId !== action.pointerId ||
    state.phase.pointerReleased
  ) {
    return state;
  }
  const phase = state.phase;
  if (!phase.movedBeyondClick) {
    exec({ kind: "detachWindowGesture" });
    exec({ kind: "cancelDragFrame" });
    const longPress =
      phase.touch && action.now - phase.pressedAt >= TOUCH_LONG_PRESS_MS;
    if (!phase.shiftPressed && phase.wasSelectedBefore && !longPress) {
      exec({
        kind: "commitSelection",
        selection: { cardIds: [phase.anchorCardId], pipeIds: [] },
      });
    }
    return { ...state, phase: IDLE_PHASE, dragFrame: null };
  }
  if (phase.spreadInsert) {
    const target = phase.spreadInsert;
    const cleared = cancelDrag(state, phase, exec);
    exec({
      kind: "commitInsertArtifactCardIntoSequence",
      cardId: phase.anchorCardId,
      spreadCardId: target.spreadCardId,
      insertIndex: target.insertIndex,
    });
    return cleared;
  }
  if (phase.mergeTargetId !== null) {
    const targetId = phase.mergeTargetId;
    const draggedCard = phase.indexAtPickup.cardsById.get(phase.anchorCardId);
    const targetCard = phase.indexAtPickup.cardsById.get(targetId);
    if (draggedCard && targetCard) {
      exec({
        kind: "startStackTucks",
        joins: [
          {
            card: draggedCard,
            from: stepCardSettle(phase.cellSettle, action.now).current,
            target: targetCard,
            slot: 0,
            surface: phase.surfacesAtPickup[phase.anchorCardId],
          },
        ],
      });
    }
    const cleared = cancelDrag(state, phase, exec);
    exec({
      kind: "commitMergeArtifactCards",
      cardId: phase.anchorCardId,
      targetCardId: targetId,
    });
    return cleared;
  }
  // A peer may have moved a held card or occupied the preview. In either
  // case cancel the whole drag instead of committing an unseen landing.
  const obstacles = obstacleForeground(action.foreground, phase.openSpread);
  const { initialCells } = phase.session;
  for (const card of action.foreground) {
    const initial = initialCells.get(card.id);
    if (!initial) continue;
    if (card.col !== initial.col || card.row !== initial.row)
      return cancelDrag(state, phase, exec);
    const landing = {
      ...card,
      col: card.col + phase.landingDelta.col,
      row: card.row + phase.landingDelta.row,
    };
    if (
      obstacles.some(
        (other) => !initialCells.has(other.id) && rectsOverlap(landing, other),
      )
    )
      return cancelDrag(state, phase, exec);
  }
  // Only the visual settle may be interrupted after release.
  exec({ kind: "detachWindowGesture" });
  exec({ kind: "notifyDragProgress", moves: null });
  if (phase.landingDelta.col !== 0 || phase.landingDelta.row !== 0) {
    exec({ kind: "commitMoveCards", moves: movesFrom(phase) });
  }
  if (!phase.animate) return finishDrag(state, exec);
  const anchorTarget = {
    col: phase.session.anchorInitialCell.col + phase.landingDelta.col,
    row: phase.session.anchorInitialCell.row + phase.landingDelta.row,
  };
  exec({ kind: "scheduleDragFrame" });
  return {
    ...state,
    phase: {
      ...phase,
      pointerReleased: true,
      cellSettle: retargetCardSettle(
        phase.cellSettle,
        cellToWorldOrigin(anchorTarget.col, anchorTarget.row),
        action.now,
      ),
    },
  };
}

function onDragTick(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "dragTick" }>,
  exec: Exec,
): State {
  if (state.phase.kind === "connectingPipe") {
    const ghost = state.phase.ghost;
    if (!ghost?.settle.active) return state;
    const settle = stepCardSettle(ghost.settle, action.now);
    if (settle.active) exec({ kind: "scheduleDragFrame" });
    return {
      ...state,
      phase: { ...state.phase, ghost: { ...ghost, settle } },
    };
  }
  if (state.phase.kind !== "draggingCards" || !state.phase.movedBeyondClick) {
    return state;
  }
  const cellSettle = stepCardSettle(state.phase.cellSettle, action.now);
  const built = buildDragFrame(
    { ...state.phase, cellSettle },
    state.phase.pointerReleased ? state.phase.indexAtPickup : action.index,
    action.now,
  );
  const stepped: DraggingCardsPhase = {
    ...state.phase,
    cellSettle,
    pipes: built.pipes,
  };
  const morphing = built.pipes.some((motion) => motion.morphing);
  if (state.phase.pointerReleased && !cellSettle.active && !morphing) {
    return finishDrag(state, exec);
  }
  if (state.phase.pointerReleased || cellSettle.active || morphing) {
    exec({ kind: "scheduleDragFrame" });
  }
  return { ...state, phase: stepped, dragFrame: built.frame };
}

function onStartResize(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "startResize" }>,
  exec: Exec,
): State {
  if (action.asSecondFinger && firstFingerOf(state.phase) !== null) {
    return onTouchDown(state, action.asSecondFinger, exec);
  }
  if (!action.editable) return state;
  const base = cancelActive(state, exec);
  const preview: CellResizeCommit = {
    cardId: action.card.id,
    widthCells: action.card.widthCells,
    heightCells: action.card.heightCells,
  };
  exec({ kind: "setStoreResizingCard", cardId: action.card.id });
  return {
    ...base,
    phase: {
      kind: "resizingCard",
      cardSnapshot: action.card,
      blocked: null,
      edge: action.edge,
      startWorld: action.startWorld,
      preview,
    },
  };
}

function resizeCommit(
  phase: Extract<CellCanvasGesturePhase, { kind: "resizingCard" }>,
  action: Extract<
    CellCanvasInteractionAction,
    { kind: "resizeMove" | "resizeEnd" }
  >,
) {
  const request = computeCellResize(
    phase.cardSnapshot,
    action.edge,
    phase.startWorld,
    action.worldPoint,
  );
  // The live card has the current position but already shows the preview
  // dimensions. Measure growth against the original size.
  const obstacles = action.obstacles ?? [];
  const { col, row } =
    obstacles.find((card) => card.id === action.cardId) ?? phase.cardSnapshot;
  return limitResizeToFreeCells(
    { ...phase.cardSnapshot, col, row },
    request,
    obstacles,
  );
}

function sameResize(a: CellResizeCommit, b: CellResizeCommit): boolean {
  return (
    a.cardId === b.cardId &&
    a.widthCells === b.widthCells &&
    a.heightCells === b.heightCells
  );
}

function onResizeMove(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "resizeMove" }>,
): State {
  if (
    state.phase.kind !== "resizingCard" ||
    state.phase.cardSnapshot.id !== action.cardId
  ) {
    return state;
  }
  const { commit, blocked } = resizeCommit(state.phase, action);
  if (sameResize(state.phase.preview, commit)) {
    if (blocked === state.phase.blocked) return state;
    return { ...state, phase: { ...state.phase, blocked } };
  }
  return {
    ...state,
    rerouteCount: state.rerouteCount + 1,
    phase: { ...state.phase, edge: action.edge, preview: commit, blocked },
  };
}

function onResizeEnd(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "resizeEnd" }>,
  exec: Exec,
): State {
  if (state.phase.kind !== "resizingCard") return state;
  const phase = state.phase;
  exec({ kind: "setStoreResizingCard", cardId: null });
  if (phase.cardSnapshot.id !== action.cardId) {
    return { ...state, phase: IDLE_PHASE };
  }
  const { commit } = resizeCommit(phase, action);
  if (
    commit.widthCells === phase.cardSnapshot.widthCells &&
    commit.heightCells === phase.cardSnapshot.heightCells
  ) {
    return { ...state, phase: IDLE_PHASE };
  }
  exec({ kind: "commitResizeCard", commit });
  return { ...state, phase: IDLE_PHASE, rerouteCount: state.rerouteCount + 1 };
}

function onStartConnect(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "startConnect" }>,
  exec: Exec,
): State {
  if (action.asSecondFinger && firstFingerOf(state.phase) !== null) {
    return onTouchDown(state, action.asSecondFinger, exec);
  }
  const base = cancelActive(state, exec);
  exec({ kind: "setStoreActivePortKey", key: null });
  exec({
    kind: "attachWindowGesture",
    gesture: "connect",
    pointerId: action.pointerId,
  });
  return {
    ...base,
    phase: {
      kind: "connectingPipe",
      pointerId: action.pointerId,
      fromCardId: action.fromCardId,
      fromPort: action.fromPort,
      cursor: action.cursor,
      target: null,
      ghost: nextWireGhost(null, { ...action, now: 0 }),
      pendingStartClient: action.clientPoint,
      touchStartClient: action.asSecondFinger?.clientPoint ?? null,
    },
  };
}

function wireDirection(fromPort: CellPort): DiscoveryDirection {
  return fromPort.direction === "output" ? "downstream" : "upstream";
}

/**
 * The drop card for a wire whose end is at `cursor`, moving as a dragged card
 * does. It takes the cursor's cell only once the cursor is past the half-way
 * line by the drag hysteresis, and glides there on the settle spring; it
 * appears in place when the wire leaves a port. Over another card it still
 * follows the cursor, and lands in the nearest free cell.
 */
function nextWireGhost(
  ghost: WireGhost | null,
  wire: {
    fromPort: CellPort;
    zoom?: number;
    animate?: boolean;
    cursor: WorldPoint;
    punched: boolean;
    now: number;
    cards: readonly CellCardModel[];
    surfaces: Readonly<Record<string, CellCardSurfaceData>>;
  },
): WireGhost {
  const direction = wireDirection(wire.fromPort);
  const landingFor = (slot: CellRect) =>
    nearestFreeRect(
      slot,
      wire.cards.filter((card) => !isAnnotationCard(card.id, wire.surfaces)),
    );
  if (ghost === null) {
    const slot = skeletonRectForDrop(wire.cursor, direction, wire.punched);
    return {
      slot,
      landing: landingFor(slot),
      settle: createCardSettle(cellToWorldOrigin(slot.col, slot.row)),
    };
  }
  const cell = snapCellWithHysteresis(
    skeletonOriginForDrop(wire.cursor, direction, wire.punched),
    ghost.slot,
    wire.zoom,
  );
  if (cell.col === ghost.slot.col && cell.row === ghost.slot.row) return ghost;
  const slot = { ...ghost.slot, col: cell.col, row: cell.row };
  return {
    slot,
    landing: landingFor(slot),
    settle:
      wire.animate === false
        ? createCardSettle(cellToWorldOrigin(cell.col, cell.row))
        : retargetCardSettle(
            ghost.settle,
            cellToWorldOrigin(cell.col, cell.row),
            wire.now,
          ),
  };
}

function onConnectMove(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "connectMove" }>,
  exec: Exec,
): State {
  if (
    state.phase.kind !== "connectingPipe" ||
    state.phase.pointerId !== action.pointerId
  ) {
    return state;
  }
  const start = state.phase.pendingStartClient ?? state.phase.touchStartClient;
  const travel = start
    ? Math.hypot(action.clientPoint.x - start.x, action.clientPoint.y - start.y)
    : Infinity;
  if (state.phase.pendingStartClient && travel < DRAG_THRESHOLD_PX)
    return state;
  const target = findWireTarget(
    state.phase.fromCardId,
    state.phase.fromPort,
    action.cursor,
    action.cards,
    action.surfaces,
    action.punched,
    action.canConnect,
    action.zoom,
    state.phase.target,
  );
  if (
    !start &&
    state.phase.cursor.x === action.cursor.x &&
    state.phase.cursor.y === action.cursor.y &&
    sameWireTarget(state.phase.target, target)
  ) {
    return state;
  }
  const previousKey = activePortKey(state.phase.target);
  const nextKey = activePortKey(target);
  if (previousKey !== nextKey) {
    exec({ kind: "setStoreActivePortKey", key: nextKey });
  }
  const ghost =
    target === null
      ? nextWireGhost(state.phase.ghost, {
          ...action,
          fromPort: state.phase.fromPort,
        })
      : null;
  if (ghost !== state.phase.ghost && ghost?.settle.active)
    exec({ kind: "scheduleDragFrame" });
  return {
    ...state,
    phase: {
      ...state.phase,
      pendingStartClient: null,
      touchStartClient:
        travel < TOUCH_SLOP_PX ? state.phase.touchStartClient : null,
      cursor: action.cursor,
      target,
      ghost,
    },
  };
}

function onConnectEnd(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "connectEnd" }>,
  exec: Exec,
): State {
  if (
    state.phase.kind !== "connectingPipe" ||
    state.phase.pointerId !== action.pointerId
  ) {
    return state;
  }
  const phase = state.phase;
  exec({ kind: "detachWindowGesture" });
  exec({ kind: "setStoreActivePortKey", key: null });
  if (action.isCancel) return { ...state, phase: IDLE_PHASE };
  // The final pointer sample has already passed through connectMove.
  if (phase.touchStartClient) {
    exec({
      kind: "openPortChooser",
      cardId: phase.fromCardId,
      portKey: cellPortKey(phase.fromPort.direction, phase.fromPort.id),
    });
    return { ...state, phase: IDLE_PHASE };
  }
  if (phase.target === null) {
    const direction = wireDirection(phase.fromPort);
    // Graph frames and notes sit below the landing and never obstruct it.
    const obstacles = action.cards.filter(
      (card) => !isAnnotationCard(card.id, action.surfaces),
    );
    // The landing outline's cell, not the cursor's nearest: the two differ
    // near a grid line or over a card, and the card lands where it was shown.
    const slot =
      phase.ghost?.landing ??
      nearestFreeRect(
        skeletonRectForDrop(phase.cursor, direction, action.punched),
        obstacles,
      );
    // Nothing free anywhere near.
    if (!skeletonFitsOnCanvas(slot, obstacles))
      return { ...state, phase: IDLE_PHASE };
    const event: CellConnectDropEmptyEvent = {
      slot,
      ghostOrigin: phase.ghost?.settle.current,
      sourceCardId: phase.fromCardId,
      sourcePortId: phase.fromPort.id,
      direction,
      worldPoint: phase.cursor,
      targetCell: {
        col: Math.floor(phase.cursor.x / CELL_SIZE),
        row: Math.floor(phase.cursor.y / CELL_SIZE),
      },
      clientPoint: action.clientPoint,
    };
    exec({ kind: "notifyConnectDropEmpty", event });
    return { ...state, phase: IDLE_PHASE, lastConnectDropEmpty: event };
  }
  exec({
    kind: "commitConnect",
    ends: connectionEnds(
      phase.fromCardId,
      phase.fromPort,
      phase.target.cardId,
      phase.target.port,
    ),
  });
  return { ...state, phase: IDLE_PHASE };
}

// ---------------------------------------------------------------------------
// Touch: a finger on the background or a card's plate taps or pans, two
// fingers pinch. A card moves only from a deliberate drag on its header.

/** Where the first finger is when a second one lands, or `null` if it cannot pinch. */
function firstFingerOf(phase: CellCanvasGesturePhase): TouchPoint | null {
  switch (phase.kind) {
    case "touchPress":
      return { pointerId: phase.pointerId, client: phase.lastClient };
    case "panning":
      if (!phase.touch) return null;
      return { pointerId: phase.pointerId, client: phase.lastClient };
    case "draggingCards":
      if (!phase.touch || phase.pointerReleased) return null;
      return { pointerId: phase.pointerId, client: phase.lastClient };
    default:
      return null;
  }
}

function midpoint(a: WorldPoint, b: WorldPoint): WorldPoint {
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
}

function onTouchDown(
  state: State,
  action: CellTouchDownAction,
  exec: Exec,
): State {
  const first = firstFingerOf(state.phase);
  // A spread or a viewer can own the first finger. The second may join a
  // canvas pinch, but must never start a tap of its own.
  if (!action.isPrimary && !first) return state;
  if (state.phase.kind === "draggingCards" && state.phase.pointerReleased)
    return onTouchDown(finishDrag(state, exec), action, exec);
  if (first === null) {
    // A third finger during a pinch, or a finger during a mouse gesture or
    // wiring, leaves the gesture alone.
    if (state.phase.kind !== "idle") return state;
    exec({
      kind: "attachWindowGesture",
      gesture: "touchPress",
      pointerId: action.pointerId,
    });
    return {
      ...state,
      phase: {
        kind: "touchPress",
        pointerId: action.pointerId,
        cardId: action.cardId,
        startClient: action.clientPoint,
        lastClient: action.clientPoint,
        pressedAt: action.now,
      },
    };
  }
  if (first.pointerId === action.pointerId) return state;
  // A header drag that turns into a pinch puts its cards back.
  const base = cancelActive(state, exec);
  const second: TouchPoint = {
    pointerId: action.pointerId,
    client: action.clientPoint,
  };
  const centre = midpoint(first.client, second.client);
  const view = action.viewport;
  const anchorWorld = {
    x: (centre.x - action.origin.x - view.x) / view.zoom,
    y: (centre.y - action.origin.y - view.y) / view.zoom,
  };
  exec({
    kind: "attachWindowGesture",
    gesture: "pinch",
    pointerIds: [first.pointerId, second.pointerId],
  });
  return {
    ...base,
    phase: {
      kind: "pinching",
      a: first,
      b: second,
      origin: action.origin,
      startDistance: Math.max(
        Math.hypot(
          first.client.x - second.client.x,
          first.client.y - second.client.y,
        ),
        1,
      ),
      startZoom: view.zoom,
      anchorWorld,
      minZoom: action.minZoom,
      maxZoom: action.maxZoom,
    },
  };
}

function onTouchPressMove(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "touchPressMove" }>,
  exec: Exec,
): State {
  const phase = state.phase;
  if (phase.kind !== "touchPress" || phase.pointerId !== action.pointerId) {
    return state;
  }
  const travelled = Math.hypot(
    action.clientPoint.x - phase.startClient.x,
    action.clientPoint.y - phase.startClient.y,
  );
  if (travelled < TOUCH_SLOP_PX) {
    return { ...state, phase: { ...phase, lastClient: action.clientPoint } };
  }
  // The slop is paid back at once, so the canvas stays under the finger.
  exec({ kind: "detachWindowGesture" });
  exec({
    kind: "panViewportBy",
    dx: action.clientPoint.x - phase.startClient.x,
    dy: action.clientPoint.y - phase.startClient.y,
  });
  exec({
    kind: "attachWindowGesture",
    gesture: "pan",
    pointerId: action.pointerId,
  });
  return {
    ...state,
    phase: {
      kind: "panning",
      pointerId: action.pointerId,
      lastClient: action.clientPoint,
      touch: true,
    },
  };
}

function onTouchPressEnd(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "touchPressEnd" }>,
  exec: Exec,
): State {
  const phase = state.phase;
  if (phase.kind !== "touchPress" || phase.pointerId !== action.pointerId) {
    return state;
  }
  exec({ kind: "detachWindowGesture" });
  if (action.isCancel) return { ...state, phase: IDLE_PHASE };
  // The canvas menu opens on this lift; a tap here would close it again.
  if (action.now - phase.pressedAt >= TOUCH_LONG_PRESS_MS) {
    return { ...state, phase: IDLE_PHASE };
  }
  if (phase.cardId === null) {
    exec({ kind: "clearSelection" });
    exec({ kind: "invokePaneClick" });
  } else {
    exec({
      kind: "commitSelection",
      selection: { cardIds: [phase.cardId], pipeIds: [] },
    });
  }
  return { ...state, phase: IDLE_PHASE };
}

function onPinchMove(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "pinchMove" }>,
  exec: Exec,
): State {
  const phase = state.phase;
  if (phase.kind !== "pinching") return state;
  const moved = { pointerId: action.pointerId, client: action.clientPoint };
  let next: PinchingPhase;
  if (phase.a.pointerId === action.pointerId) {
    next = { ...phase, a: moved };
  } else if (phase.b.pointerId === action.pointerId) {
    next = { ...phase, b: moved };
  } else {
    return state;
  }
  const distance = Math.hypot(
    next.a.client.x - next.b.client.x,
    next.a.client.y - next.b.client.y,
  );
  const zoom = Math.min(
    Math.max((next.startZoom * distance) / next.startDistance, next.minZoom),
    next.maxZoom,
  );
  // The world point first under the midpoint follows the midpoint, so two
  // fingers moving together also pan.
  const centre = midpoint(next.a.client, next.b.client);
  exec({
    kind: "setViewport",
    viewport: {
      x: centre.x - next.origin.x - next.anchorWorld.x * zoom,
      y: centre.y - next.origin.y - next.anchorWorld.y * zoom,
      zoom,
    },
  });
  return { ...state, phase: next };
}

function onPinchEnd(
  state: State,
  action: Extract<CellCanvasInteractionAction, { kind: "pinchEnd" }>,
  exec: Exec,
): State {
  const phase = state.phase;
  if (phase.kind !== "pinching") return state;
  let remaining: TouchPoint;
  if (phase.a.pointerId === action.pointerId) {
    remaining = phase.b;
  } else if (phase.b.pointerId === action.pointerId) {
    remaining = phase.a;
  } else {
    return state;
  }
  exec({ kind: "detachWindowGesture" });
  // The browser took the touch: nothing continues under the other finger.
  if (action.isCancel) return { ...state, phase: IDLE_PHASE };
  // The finger left down keeps panning from where it is, with no jump.
  exec({
    kind: "attachWindowGesture",
    gesture: "pan",
    pointerId: remaining.pointerId,
  });
  return {
    ...state,
    phase: {
      kind: "panning",
      pointerId: remaining.pointerId,
      lastClient: remaining.client,
      touch: true,
    },
  };
}

export const cellCanvasInteractionReducer: EffectReducer<
  CellCanvasInteractionState,
  CellCanvasInteractionAction,
  CellCanvasInteractionEffect
> = (state, action, exec) => {
  if (
    state.phase.kind === "pinching" &&
    "asSecondFinger" in action &&
    action.asSecondFinger
  )
    return state;
  switch (action.kind) {
    case "canvasPress":
      return onCanvasPress(state, action, exec);
    case "spaceDown":
    case "spaceUp": {
      const spaceHeld = action.kind === "spaceDown";
      return state.spaceHeld === spaceHeld ? state : { ...state, spaceHeld };
    }
    case "panMove":
      return onPanMove(state, action, exec);
    case "panEnd":
      return onPanEnd(state, action, exec);
    case "touchDown":
      return onTouchDown(state, action, exec);
    case "touchPressMove":
      return onTouchPressMove(state, action, exec);
    case "touchPressEnd":
      return onTouchPressEnd(state, action, exec);
    case "pinchMove":
      return onPinchMove(state, action, exec);
    case "pinchEnd":
      return onPinchEnd(state, action, exec);
    case "marqueeMove":
      return onMarqueeMove(state, action, exec);
    case "marqueeEnd":
      return onMarqueeEnd(state, action, exec);
    case "cardPointerDown":
      return onCardPointerDown(state, action, exec);
    case "dragMove":
      return onDragMove(state, action, exec);
    case "dragUp":
      return onDragUp(state, action, exec);
    case "dragTick":
      return onDragTick(state, action, exec);
    case "startResize":
      return onStartResize(state, action, exec);
    case "resizeMove":
      return onResizeMove(state, action);
    case "resizeEnd":
      return onResizeEnd(state, action, exec);
    case "startConnect":
      return onStartConnect(state, action, exec);
    case "connectMove":
      return onConnectMove(state, action, exec);
    case "connectEnd":
      return onConnectEnd(state, action, exec);
    case "cancelGesture":
      return cancelActive(state, exec);
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
};
