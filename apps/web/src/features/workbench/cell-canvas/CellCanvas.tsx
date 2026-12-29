"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown } from "lucide-react";

import { ErrorBoundary } from "@/components/error-boundary";
import { IconButton } from "@/components/ui/button";
import { deferWhileFeedbackFrozen } from "@/features/feedback/use-feedback-freeze";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import { DiscoverySkeleton } from "./DiscoverySkeleton";
import {
  nearestFreeRect,
  skeletonRectForDrop,
  skeletonSocket,
} from "./discovery-slot";
import { CellCanvasProvider, CellViewportLayer } from "./CellCanvasContext";
import {
  CellArtifactMergeSuggestionOverlay,
  CellArtifactMergeTargetOverlay,
  CellDockedBridgeLayer,
  CellEdgeSelectorPill,
  CellLandingOutlines,
  CellMarqueeOverlay,
  CellRemotePresenceLayer,
} from "./CellGlassOverlays";
import type { NamedGraphPresentation } from "./named-graph-presentation";
import { pipeEmphasis } from "./pipe-emphasis";
import { splitPipeChannels } from "./pipe-channels";
import { PipeChannelMenu } from "./PipeChannelMenu";
import { CellAnnotationCard } from "./cards/CellAnnotationCard";
import { CellNamedGraph } from "./cards/CellNamedGraph";
import { CellArtifactCard, CellCollectionCard } from "./cards/CellArtifactCard";
import { CellCardBoundary } from "./cards/CellCardBoundary";
import { CellOriginSource } from "./cards/CellOriginSource";
import { CellOperatorCard } from "./cards/CellOperatorCard";
import { CellStackTuckLayer, type StackTuck } from "./cards/CellStackTuckLayer";
import { CellSelectionLinkLayer } from "./CellSelectionLinkLayer";
import { CellPortChooser } from "./CellPortChooser";
import {
  useSelectionLinksContext,
  type SelectionLinkLine,
} from "../artifacts/selection-links/SelectionLinksContext";
import { noteCanvasCameraMotion } from "../artifacts/geo-map/map-snapshot-store";
import {
  computeSequenceSpreadLayout,
  findArtifactMergeSuggestions,
  type ArtifactMergeOrder,
  type ArtifactMergeSuggestion,
  type OpenSequenceSpreadLayout,
} from "./cell-artifact-stacking";
import type {
  ArtifactCardSurfaceData,
  CellCardSurfaceData,
  CellConnectDropEmptyEvent,
  CellDockedJoin,
  CellExecutionAppendixOutput,
  CellFieldOptionsLister,
  CellRemotePeerState,
  CellResizeCommit,
  CellResizeEdge,
  CellSelectionSnapshot,
  CellViewportApi,
  InlineArtifactEditingProps,
} from "./cell-contracts";
import {
  cellCanvasInteractionReducer,
  createInitialCellCanvasInteractionState,
  indexGraph,
  portColor,
  previewPoints,
  resolvePortColor,
  restingScene,
  wellKey,
  type CellCanvasInteractionAction,
  type CellCanvasInteractionEffect,
  type CellCardMove,
  type CellTouchDownAction,
  type CellConnectionEnds,
  type GraphIndex,
  type OpenSpreadSnapshot,
  type StackTuckJoin,
} from "./cell-canvas-interaction-reducer";
import {
  isBackdropCard,
  membersAfterChange,
  type CanAssignToGraph,
  type CellMembershipChange,
} from "./graph-membership";
import { frameAroundMembers } from "./graph-frame-cards";
import {
  cardNearViewport,
  cardPictureEdge,
  cardPreviewMode,
} from "./cell-card-geometry";
import type { detectCellDockedJoins } from "./cell-docking";
import {
  computeRestingRoutes,
  stabilizeConnectedPorts,
  type CachedRestingRoutes,
} from "./cell-routing-cache";
import { curveConnection } from "./connection-curves";
import {
  CellConnectionPreview,
  CellGlassStage,
  type CellGlassLook,
  type LiveConnectionPreview,
  type StagePipe,
  type StageViewport,
  type StageWell,
} from "./cell-glass-stage";
import { DEFAULT_CELL_GLASS_LOOK, DEFAULT_CELL_ROUTING } from "./cell-look";
import {
  CELL_SIZE,
  cardWorldRect,
  cellToWorldOrigin,
  portAnchorCenter,
  portSide,
  type CellCardModel,
  type CellCoord,
  type CellGraph,
  type CellPipePaths,
  type CellPort,
  type CellRoutingOptions,
  type CellRoutingResult,
  type WorldPoint,
  cellPortKey,
} from "./cell-model";
import { solvePipeAttachmentAnchors } from "./cell-pipe-attachments";
import { portChooserSources } from "./cell-port-chooser";
import { DEFAULT_NODE_WIDTH } from "../authoring/node-layout";
import { useOperatorConfigLod } from "./use-operator-lod";
import { nextPassiveInterior, zoomOpticsStyle } from "./zoom-lod";
import { createCellInteractionStore } from "./cell-store";
import type { ScreenBox } from "./cell-fit-clearance";
import { shouldAnimateMotion } from "./cell-transitions";
import {
  MAX_CELL_ZOOM,
  MIN_CELL_ZOOM,
  useCellViewport,
  type CameraMotion,
  type ViewportMotion,
  type WorldBounds,
} from "./use-cell-viewport";
import { useFadeZoom } from "./use-fade-zoom";
import { useRemoteCellDrag } from "./use-remote-cell-drag";

export type { CellCardMove, CellConnectionEnds, CellMembershipChange };

export interface CellCanvasStats {
  cards: number;
  pipes: number;
  deepCount: number;
  reroutes: number;
  draggedCardId: string | null;
}

export interface CellCanvasDebugApi {
  setViewAt: (
    wx: number,
    wy: number,
    zoom: number,
    sx?: number,
    sy?: number,
  ) => StageViewport;
  getViewport: () => StageViewport;
  getStats: () => CellCanvasStats;
  getSelection: () => CellSelectionSnapshot;
  setSelection: (next: {
    cardIds?: Iterable<string>;
    pipeIds?: Iterable<string>;
  }) => void;
  lastConnectDropEmpty: CellConnectDropEmptyEvent | null;
  fit: () => void;
}

declare global {
  interface Window {
    __cellCanvas?: CellCanvasDebugApi;
  }
}

export interface CellCanvasViewportHandle {
  getViewport(): { x: number; y: number; zoom: number };
  /** The requested camera position differs from the last rendered frame. */
  isMoving(): boolean;
  fitBounds(bounds: WorldBounds, paddingRatio?: number, maxZoom?: number): void;
  screenToWorld(clientX: number, clientY: number): WorldPoint;
  worldToScreen(world: WorldPoint): WorldPoint;
  zoomBy(factor: number): void;
}

export interface CellCanvasHandle {
  viewportHandle: CellCanvasViewportHandle;
  fitGraph(
    paddingRatio?: number,
    maxZoom?: number,
    minZoom?: number,
    motion?: ViewportMotion,
  ): void;
  fitCards(
    cardIds: readonly string[],
    paddingRatio?: number,
    maxZoom?: number,
    motion?: ViewportMotion,
  ): void;
  zoomAtCenter(nextZoom: number): void;
  zoomBy(factor: number): void;
  zoomIn(): void;
  zoomOut(): void;
  resetZoom(): void;
  viewAt(
    worldX: number,
    worldY: number,
    zoom: number,
    screenX?: number,
    screenY?: number,
    motion?: ViewportMotion,
  ): StageViewport;
  /** The world point at the middle of the canvas, and the zoom: what `viewAt` restores. */
  viewCenter(): StageViewport;
  cancelGesture(): void;
  isMarqueeActive(): boolean;
  /** Opens the port chooser on a card: wiring by name instead of a drag. */
  openPortChooser(cardId: string): void;
}

export interface CellCanvasProps extends InlineArtifactEditingProps {
  graph: CellGraph;
  /** Actions and local state of each Graph's frame, by Graph id. */
  namedGraphs?: ReadonlyMap<string, NamedGraphPresentation>;
  mutedCardIds?: ReadonlySet<string>;
  /** A marquee may only pick pipes with both original endpoints visible. */
  wholePipeIds?: ReadonlySet<string>;
  surfaceById: Readonly<Record<string, CellCardSurfaceData>>;
  /** A port to light in a render fixture, using the same key as a wiring target. */
  previewPortKey?: string | null;
  /** The card look, and the camera motion the Canvas lab tunes. */
  look?: CellGlassLook & Partial<CameraMotion>;
  routing?: CellRoutingOptions;
  editable?: boolean;
  selectedCardIds?: ReadonlySet<string>;
  selectedPipeIds?: ReadonlySet<string>;
  inspectedPipeId?: string | null;
  remotePeers?: readonly CellRemotePeerState[];
  remoteDragScope?: string | null;
  fitLeftClearance?: number;
  /** See `UseCellViewportOptions.getFitObstacles`. */
  getFitObstacles?: () => readonly ScreenBox[] | null;
  autoFitOnMount?: boolean;
  dataGraph?: string;
  exposeDebugApi?: boolean;
  /**
   * A drop. `membership` comes with it when the cards crossed the frame of a
   * Graph: write both as one batch (`graphCommandsFromCellMovesForDocument`).
   */
  onMoveCards?: (
    moves: readonly CellCardMove[],
    membership?: CellMembershipChange,
  ) => void;
  /**
   * Whether dropped cards may join or leave a Graph. Unset, a drop never changes
   * who belongs to one, and a frame stretches after its members wherever they go.
   */
  canAssignToGraph?: CanAssignToGraph;
  onDragCardsProgress?: (positions: readonly CellCardMove[] | null) => void;
  /** A canvas gesture (drag, pan, marquee, resize, connect) started or ended. */
  onGestureActiveChange?: (active: boolean) => void;
  /** A pointer gesture inside an open sequence spread started or ended. */
  onSpreadGestureActiveChange?: (active: boolean) => void;
  onResizeCard?: (commit: CellResizeCommit) => void;
  onCanConnect?: (candidate: CellConnectionEnds) => boolean;
  onConnect?: (connection: CellConnectionEnds) => void;
  onConnectDropEmpty?: (event: CellConnectDropEmptyEvent) => void;
  /** A click on a selected node's title tab: offer nodes to swap it for. */
  onSwapCard?: (cardId: string) => void;
  /** The card whose swap search covers its title tab. */
  swappingCardId?: string | null;
  onRemoveCards?: (cardIds: readonly string[]) => void;
  onRemovePipes?: (pipeIds: readonly string[]) => void;
  onSelectionChange?: (selection: CellSelectionSnapshot) => void;
  onPaneClick?: () => void;
  /**
   * The Hand tool is on: a primary press anywhere on the canvas pans, as a
   * held Space or the middle button does. Off, a primary press on empty
   * canvas draws a marquee.
   */
  handTool?: boolean;
  onSelectEdgeAttachment?: (pipeId: string, anchor?: WorldPoint) => void;
  onOperatorRun?: (cardId: string) => void;
  /** A field's new value: a primitive, or a whole object or list. */
  onOperatorConfigChange?: (
    cardId: string,
    fieldId: string,
    value: unknown,
  ) => void;
  /** Opens or closes one config section of a card. */
  onOperatorToggleConfigSection?: (
    cardId: string,
    sectionKey: string,
    open: boolean,
  ) => void;
  onOperatorAddPlug?: (cardId: string, portName: string) => void;
  onOperatorRemovePlug?: (
    cardId: string,
    portName: string,
    plugId: string,
  ) => void;
  onOperatorReorderPlug?: (
    cardId: string,
    portName: string,
    plugId: string,
    toIndex: number,
  ) => boolean | void;
  onOperatorToggleAppendix?: (cardId: string) => void;
  /** Preview in the Stage, including on a read-only canvas. */
  onOutputPortClick?: (
    cardId: string,
    output: CellExecutionAppendixOutput,
  ) => void;
  /** Explicitly place or reveal a linked output card on this canvas. */
  onPlaceOutputPort?: (
    cardId: string,
    output: CellExecutionAppendixOutput,
  ) => void;
  activeServicePort?: { cardId: string; portId: string } | null;
  /** Opens the engine picker for an empty required service input. */
  onPickServiceEngine?: (cardId: string, portName: string) => void;
  /**
   * The choices one of a card's fields could hold, read from the saved node it
   * stands for. Unset, every field stays the plain control its schema names.
   */
  onOperatorListFieldOptions?: CellFieldOptionsLister;
  /** Moves one setting up into its card's input-port band (`config.<field>`). */
  onOperatorPromoteConfigField?: (cardId: string, fieldId: string) => void;
  /**
   * Returns one setting from the input-port band to its inline editor,
   * dropping what fills it, if anything.
   */
  onOperatorUnbindConfigField?: (cardId: string, fieldId: string) => void;
  onAnnotationTextChange?: (cardId: string, text: string) => void;
  /** `#rrggbb`, as the document stores it. */
  onAnnotationColorChange?: (cardId: string, color: string) => void;
  onArtifactInspect?: (cardId: string) => void;
  onArtifactDownload?: (cardId: string, format: string | null) => void;
  onArtifactSaveToLibrary?: (cardId: string) => void;
  onArtifactEdit?: (
    cardId: string,
    options?: { dialog?: boolean; focused?: boolean },
  ) => void;
  onConvertToSchemaBuilder?: (cardId: string) => void;
  onArtifactDuplicateAndEdit?: (cardId: string) => void;
  onArtifactRename?: (cardId: string, title: string | null) => void;
  /** Whether one artifact card's items may join another's sequence. */
  canMergeArtifactCards?: (
    sourceCardId: string,
    targetCardId: string,
  ) => boolean;
  /** Joins the source card's items onto the target's sequence; the source goes. */
  onMergeArtifactCards?: (
    sourceCardId: string,
    targetCardId: string,
    order?: ArtifactMergeOrder,
  ) => void;
  onReorderArtifactCardItem?: (
    cardId: string,
    fromIndex: number,
    toIndex: number,
  ) => void;
  /** Joins a whole flush run onto one card, in the run's visual order. */
  onMergeArtifactCardRun?: (
    cardIds: readonly string[],
    targetCardId: string,
  ) => void;
  /** Inserts a dragged card's items into an open sequence at `insertIndex`. */
  onInsertArtifactCardIntoSequence?: (
    sourceCardId: string,
    targetCardId: string,
    insertIndex: number,
  ) => void;
  /** Pulls one item out of a sequence onto its own card, at `targetCell`. */
  onExtractArtifactCardItem?: (
    cardId: string,
    index: number,
    targetCell?: CellCoord,
  ) => void;
  /** Takes one item out of a sequence and off the canvas. */
  onRemoveArtifactCardItem?: (cardId: string, index: number) => void;
  onUngroupArtifactCard?: (cardId: string) => void;
  /** Reports a decoded image artifact's natural pixel dimensions. */
  onArtifactImageLoad?: (
    imageUrl: string,
    size: { width: number; height: number },
  ) => void;
  onCollectionRemoveMember?: (cardId: string, memberId: string) => void;
  onHandleReady?: (handle: CellCanvasHandle | null) => void;
  /**
   * Opens the named cards or steps in the Stage. F, a card's Focus button
   * and Inspect call it with one id, or two when exactly two cards are held.
   */
  onOpenInStage?: (ids: readonly string[]) => void;
  onViewportZoomChange?: (zoom: number) => void;
  onStatsChange?: (stats: CellCanvasStats) => void;
  children?: React.ReactNode;
}

export { DEFAULT_CELL_GLASS_LOOK, DEFAULT_CELL_ROUTING };

const CellArtifactSequenceSpread = React.lazy(() =>
  import("./cards/CellArtifactSequenceSpread").then(
    ({ CellArtifactSequenceSpread }) => ({
      default: CellArtifactSequenceSpread,
    }),
  ),
);

const EMPTY_ID_SET: ReadonlySet<string> = new Set();
const EMPTY_PORT_IDS: ReadonlySet<string> = new Set();
const EMPTY_PIPES: readonly StagePipe[] = [];
const EMPTY_WELLS: readonly StageWell[] = [];
const EMPTY_REMOTE_PEERS: readonly CellRemotePeerState[] = [];

/**
 * The card a read-only canvas draws: the same model with its resize affordance
 * off. Cards are `React.memo`'d, so this projection is cached by source
 * identity in a `WeakMap` — an unrelated canvas rerender hands every card the
 * exact same object and the memo holds — while a replaced card model still
 * projects fresh.
 */
const readOnlyCardProjection = new WeakMap<CellCardModel, CellCardModel>();

export function projectReadOnlyCard(card: CellCardModel): CellCardModel {
  if (!card.resizable) return card;
  const projected = readOnlyCardProjection.get(card);
  if (projected) return projected;
  const fresh: CellCardModel = { ...card, resizable: false };
  readOnlyCardProjection.set(card, fresh);
  return fresh;
}
/** Whether a card stands for a whole Graph folded into a capsule. */
function isFolded(
  cardId: string,
  surfaces: Readonly<Record<string, CellCardSurfaceData>>,
  namedGraphs: ReadonlyMap<string, NamedGraphPresentation> | undefined,
): boolean {
  const surface = surfaces[cardId];
  return (
    surface?.kind === "graph" &&
    namedGraphs?.get(surface.graphId)?.collapsed === true
  );
}

/** Cells between a card and the node the port chooser adds beside it. */
const CHOOSER_NODE_GAP_CELLS = 3;
/** The landing outline of the card a wire dropped on empty canvas places. */
const WIRE_DROP_GHOST_ID = "wire-drop";
const NO_SELECTION_LINK_LINES: readonly SelectionLinkLine[] = [];

const s = stylex.create({
  root: {
    position: "relative",
    width: "100%",
    height: "100%",
    overflow: "hidden",
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
    cursor: "default",
    touchAction: "none",
    // iOS Safari: an edge drag must not rubber-band or pull to refresh, and a
    // long press must not raise the text loupe or the link callout. Inputs,
    // editable text, and bodies that set `user-select: text` keep selection.
    overscrollBehavior: "none",
    userSelect: "none",
    WebkitUserSelect: "none",
    WebkitTouchCallout: "none",
  },
  // Over the cards and their overlays (6), under the canvas chrome (10).
  panCover: {
    position: "absolute",
    inset: 0,
    zIndex: 7,
    cursor: "grab",
  },
  panCoverGrabbing: { cursor: "grabbing" },
  cardSlot: { display: "contents" },
  mutedSlot: {
    position: "absolute",
    top: 0,
    left: 0,
    opacity: 0.21,
    filter: "grayscale(90%)",
    pointerEvents: "none",
  },
  world: {
    position: "absolute",
    top: 0,
    left: 0,
    zIndex: 4,
    width: "1px",
    height: "1px",
    overflow: "visible",
    transformOrigin: "0 0",
    pointerEvents: "none",
    willChange: "transform",
  },
  // Cards inherit this; the layer itself has no box to catch the pointer.
  cards: {
    position: "absolute",
    top: 0,
    left: 0,
    pointerEvents: "auto",
  },
});

// ---------------------------------------------------------------------------
// Pure helpers

function setsEqual(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const item of a) {
    if (!b.has(item)) return false;
  }
  return true;
}

export function cellGraphBounds(cards: readonly CellCardModel[]): WorldBounds {
  if (cards.length === 0) {
    return { x: 0, y: 0, width: CELL_SIZE, height: CELL_SIZE };
  }
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const card of cards) {
    const rect = cardWorldRect(card);
    minX = Math.min(minX, rect.x);
    minY = Math.min(minY, rect.y);
    maxX = Math.max(maxX, rect.x + rect.width);
    maxY = Math.max(maxY, rect.y + rect.height);
  }
  return {
    x: minX - CELL_SIZE,
    y: minY - CELL_SIZE * 0.5,
    width: maxX - minX + CELL_SIZE * 2,
    height: maxY - minY + CELL_SIZE,
  };
}

// ---------------------------------------------------------------------------

type GestureListeners = {
  move: (event: PointerEvent) => void;
  up: (event: PointerEvent) => void;
  capture: boolean;
};

function detachGestureListeners(slot: {
  current: GestureListeners | null;
}): void {
  const listeners = slot.current;
  if (!listeners) return;
  window.removeEventListener("pointermove", listeners.move, listeners.capture);
  window.removeEventListener("pointerup", listeners.up, listeners.capture);
  window.removeEventListener("pointercancel", listeners.up, listeners.capture);
  window.removeEventListener("lostpointercapture", listeners.up);
  slot.current = null;
}

/**
 * Text a person can copy, paste or spell-check: the right button keeps the
 * browser's menu there and does not pan. The canvas menu trigger
 * (`shell/canvas-menu/canvas-menu-target.ts`) uses the same list.
 */
const NATIVE_MENU_SELECTOR =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"]';

/**
 * Where Space is not the pan key: text entry, the controls Space presses,
 * and any dialog or menu over the canvas.
 */
const SPACE_OWNED_SELECTOR = [
  "input",
  "textarea",
  "select",
  "button",
  "a[href]",
  "summary",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="radio"]',
  '[role="tab"]',
  '[role="option"]',
  '[role="menuitem"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
].join(", ");

/**
 * What a finger on a card's plate leaves to the element under it: form
 * controls, buttons, links, and embedded viewers (maps, scans, scrolled
 * bodies) that pan and zoom themselves. A button marked
 * `data-cell-touch-pan` — a row in a list that fills a card's body — is not
 * owned: a finger pans from it, and a tap still clicks it.
 */
const TOUCH_OWNED_SELECTOR = [
  "input:not(:disabled)",
  // An unfocused textarea on a card plate yields one-finger drags to canvas
  // panning; once focused, it keeps native scrolling and cursor gestures.
  "textarea:not(:disabled):focus",
  "select:not(:disabled)",
  "button:not(:disabled):not([data-cell-touch-pan])",
  "a[href]",
  '[contenteditable]:not([contenteditable="false"])',
  ...["button", "slider", "switch", "checkbox", "tab", "menuitem"].map(
    (role) => `[role="${role}"]:not([aria-disabled="true"])`,
  ),
  ".nodrag",
  ".nopan",
  "[data-cell-interactive-viewport]",
].join(", ");

/** The part of a card a finger moves it by; everywhere else a finger pans. */
const TOUCH_DRAG_HANDLE_SELECTOR =
  '[data-card-header="true"], [data-graph-name="true"]';

/** How long a lifted finger's click may trail its `pointerup`. */
const TAP_CLICK_GRACE_MS = 600;

/**
 * Swallows the click a finger's lift still owes the page. The chooser opens
 * on that lift, so the click lands on its fresh backdrop, and a modal that
 * closes on an outside click would shut the moment it opened — unless the
 * port happened to sit under the dialog.
 */
function swallowTapClick(): void {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  const timer = window.setTimeout(() => stop(), TAP_CLICK_GRACE_MS);
  const stop = () => {
    window.clearTimeout(timer);
    window.removeEventListener("click", swallow, true);
  };
  window.addEventListener("click", swallow, true);
}

function isTouch(event: React.PointerEvent): boolean {
  return event.pointerType === "touch";
}

/** The element under `target`, inside `card`, that matches `selector`. */
function closestInside(
  target: EventTarget,
  card: Element,
  selector: string,
): Element | null {
  if (!(target instanceof Element)) return null;
  const found = target.closest(selector);
  return found && card.contains(found) ? found : null;
}

/**
 * Whether a finger at `target` lands in a part of `card` the browser scrolls:
 * a body that overflows and lets the person scroll it. Such a press belongs to
 * the browser, which takes it back with `pointercancel` once it starts
 * scrolling, so the canvas must not pan in the moves before that.
 */
function inScrollableRegion(target: EventTarget, card: Element): boolean {
  if (!(target instanceof Element)) return false;
  for (
    let element: Element | null = target;
    element && element !== card;
    element = element.parentElement
  ) {
    const style = window.getComputedStyle(element);
    if (style.touchAction === "none") continue;
    const scrollsY =
      (style.overflowY === "auto" || style.overflowY === "scroll") &&
      element.scrollHeight > element.clientHeight + 1;
    const scrollsX =
      (style.overflowX === "auto" || style.overflowX === "scroll") &&
      element.scrollWidth > element.clientWidth + 1;
    if (scrollsY || scrollsX) return true;
  }
  return false;
}

function cancelDragFrame(frameRef: { current: number }): void {
  if (frameRef.current === 0) return;
  cancelAnimationFrame(frameRef.current);
  frameRef.current = 0;
}

function createCanvasGeometryCache() {
  let routes: CachedRestingRoutes | null = null;
  let connectedPorts: ReadonlyMap<string, ReadonlySet<string>> | null = null;
  return {
    computeRoutes: (
      cards: readonly CellCardModel[],
      pipes: readonly CellGraph["pipes"][number][],
      punched: boolean,
      routing: CellRoutingOptions,
    ) =>
      computeRestingRoutes(
        routes,
        cards,
        pipes,
        resolvePortColor,
        punched,
        routing,
      ),
    stabilizePorts: (next: ReadonlyMap<string, ReadonlySet<string>>) =>
      stabilizeConnectedPorts(connectedPorts, next),
    commit(
      nextRoutes: CachedRestingRoutes,
      nextPorts: ReadonlyMap<string, ReadonlySet<string>>,
    ) {
      routes = nextRoutes;
      connectedPorts = nextPorts;
    },
  };
}

export function CellCanvas({
  graph,
  namedGraphs,
  mutedCardIds,
  wholePipeIds,
  surfaceById,
  previewPortKey = null,
  look = DEFAULT_CELL_GLASS_LOOK,
  routing = DEFAULT_CELL_ROUTING,
  editable = true,
  selectedCardIds,
  selectedPipeIds,
  inspectedPipeId = null,
  remotePeers = EMPTY_REMOTE_PEERS,
  remoteDragScope,
  fitLeftClearance = 0,
  getFitObstacles,
  autoFitOnMount = true,
  dataGraph,
  exposeDebugApi = false,
  onMoveCards,
  canAssignToGraph,
  onDragCardsProgress,
  onGestureActiveChange,
  onSpreadGestureActiveChange,
  onResizeCard,
  onCanConnect,
  onConnect,
  onConnectDropEmpty,
  onSwapCard,
  swappingCardId = null,
  onRemoveCards,
  onRemovePipes,
  onSelectionChange,
  onPaneClick,
  handTool = false,
  onSelectEdgeAttachment,
  onOperatorRun,
  onOperatorConfigChange,
  onOperatorToggleConfigSection,
  onOperatorAddPlug,
  onOperatorRemovePlug,
  onOperatorReorderPlug,
  onOperatorToggleAppendix,
  onOutputPortClick,
  onPlaceOutputPort,
  activeServicePort,
  onPickServiceEngine,
  onOperatorListFieldOptions,
  onOperatorPromoteConfigField,
  onOperatorUnbindConfigField,
  onAnnotationColorChange,
  onAnnotationTextChange,
  onArtifactInspect,
  onArtifactDownload,
  onArtifactSaveToLibrary,
  onArtifactEdit,
  onConvertToSchemaBuilder,
  onArtifactDuplicateAndEdit,
  onArtifactRename,
  canMergeArtifactCards,
  onMergeArtifactCards,
  onReorderArtifactCardItem,
  onMergeArtifactCardRun,
  onInsertArtifactCardIntoSequence,
  onExtractArtifactCardItem,
  onRemoveArtifactCardItem,
  onUngroupArtifactCard,
  onArtifactImageLoad,
  inlineEditingCardId,
  onSetInlineEditingCardId,
  onInlineArtifactSaved,
  onCollectionRemoveMember,
  onHandleReady,
  onOpenInStage,
  onViewportZoomChange,
  onStatsChange,
  children,
}: CellCanvasProps) {
  const selectionLinks = useSelectionLinksContext();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const punched = look.well === "punched";
  const {
    viewport,
    panBy,
    scheduleViewport,
    getViewport,
    takeOver,
    flushPan,
    zoomAtCenter,
    zoomBy,
    zoomIn,
    zoomOut,
    resetZoom,
    fitRect,
    viewAt,
    viewCenter,
    screenToWorld,
    worldToScreen,
  } = useCellViewport(containerRef, {
    fitLeftClearance,
    getFitObstacles,
    motion: look,
  });

  // The canvas's own size, for deciding which cards are on screen. Measured
  // before the first paint: until then no card counts as on screen, so no
  // settled preview starts fetching for a card that turns out far away.
  const [viewSize, setViewSize] = React.useState({ width: 0, height: 0 });
  React.useLayoutEffect(() => {
    const element = containerRef.current;
    if (!element) return;
    const measure = () => {
      const width = element.clientWidth;
      const height = element.clientHeight;
      setViewSize((current) =>
        current.width === width && current.height === height
          ? current
          : { width, height },
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // Settled map cards' frames are drawn on a hidden map; none starts while the
  // camera moves. Primitive deps: a re-render with the same camera is no motion.
  React.useEffect(() => {
    noteCanvasCameraMotion();
  }, [viewport.x, viewport.y, viewport.zoom]);

  const [store] = React.useState(createCellInteractionStore);
  const selection = React.useSyncExternalStore(
    store.subscribeSelection,
    store.getDisplayedSelection,
    store.getDisplayedSelection,
  );
  const marquee = React.useSyncExternalStore(
    store.subscribeMarquee,
    store.getMarquee,
    store.getMarquee,
  );

  const onOpenInStageRef = React.useRef(onOpenInStage);
  React.useLayoutEffect(() => {
    onOpenInStageRef.current = onOpenInStage;
  }, [onOpenInStage]);
  const openCardsInStage = React.useCallback((ids: readonly string[]) => {
    if (ids.length === 0) return;
    onOpenInStageRef.current?.(ids);
  }, []);
  const inspectArtifact = React.useCallback(
    (cardId: string) => openCardsInStage([cardId]),
    [openCardsInStage],
  );
  const openCardInStage = React.useCallback(
    (cardId: string) => {
      const selected = store.getSelection().cardIds;
      if (selected.size === 2 && selected.has(cardId)) {
        openCardsInStage([
          cardId,
          ...[...selected].filter((id) => id !== cardId),
        ]);
        return;
      }
      openCardsInStage([cardId]);
    },
    [openCardsInStage, store],
  );

  const [hoveredPipeId, setHoveredPipeId] = React.useState<string | null>(null);
  const [channelMenu, setChannelMenu] = React.useState<{
    pipeIds: readonly string[];
    point: WorldPoint;
  } | null>(null);
  /** Cards sliding under a stack they just joined, drawn until they land. */
  const [stackTucks, setStackTucks] = React.useState<readonly StackTuck[]>([]);
  const stackTuckSeqRef = React.useRef(0);
  /** The sequence card laid open in place. */
  const [expandedSequenceId, setExpandedSequenceId] = React.useState<
    string | null
  >(null);
  /** Current step offset of the open spread, for external card drops. */
  const [spreadWindowStart, setSpreadWindowStart] = React.useState(0);
  /** How many cards the open spread shows, once a person resized it. */
  const [spreadVisibleCount, setSpreadVisibleCount] = React.useState<
    number | undefined
  >(undefined);
  /** The visible canvas width in world units when the spread opened. */
  const [spreadViewportWidth, setSpreadViewportWidth] = React.useState<
    number | undefined
  >(undefined);

  const graphRef = React.useRef(graph);
  const surfaceByIdRef = React.useRef(surfaceById);
  const namedGraphsRef = React.useRef(namedGraphs);
  const foregroundCardsRef = React.useRef<readonly CellCardModel[]>(
    graph.cards,
  );
  const indexRef = React.useRef<GraphIndex | null>(null);
  const dockingRef = React.useRef<ReturnType<
    typeof detectCellDockedJoins
  > | null>(null);
  const layoutRef = React.useRef<CellRoutingResult | null>(null);
  const selectablePathsRef = React.useRef<CellPipePaths | null>(null);
  const routingRef = React.useRef(routing);
  const viewportRef = React.useRef(viewport);
  const rerouteRef = React.useRef(0);
  const draggedRef = React.useRef<string | null>(null);
  const editableRef = React.useRef(editable);
  const punchedRef = React.useRef(punched);
  const stackLookRef = React.useRef({
    stackStyle: look.stackStyle,
    corners: look.corners,
  });
  const lastDropEmptyRef = React.useRef<CellConnectDropEmptyEvent | null>(null);
  /** The card the port chooser is open on, and the port a finger tapped. */
  const [portChooserAt, setPortChooserAt] = React.useState<{
    cardId: string;
    portKey: string | null;
  } | null>(null);
  const onMoveCardsRef = React.useRef(onMoveCards);
  const canAssignToGraphRef = React.useRef(canAssignToGraph);
  const onDragCardsProgressRef = React.useRef(onDragCardsProgress);
  const onGestureActiveChangeRef = React.useRef(onGestureActiveChange);
  const onSpreadGestureActiveChangeRef = React.useRef(
    onSpreadGestureActiveChange,
  );
  const onResizeCardRef = React.useRef(onResizeCard);
  const onCanConnectRef = React.useRef(onCanConnect);
  const onConnectRef = React.useRef(onConnect);
  const onConnectDropEmptyRef = React.useRef(onConnectDropEmpty);
  const onRemoveCardsRef = React.useRef(onRemoveCards);
  const onRemovePipesRef = React.useRef(onRemovePipes);
  const onSelectionChangeRef = React.useRef(onSelectionChange);
  const onPaneClickRef = React.useRef(onPaneClick);
  const onSelectEdgeAttachmentRef = React.useRef(onSelectEdgeAttachment);
  const canMergeArtifactCardsRef = React.useRef(canMergeArtifactCards);
  const onMergeArtifactCardsRef = React.useRef(onMergeArtifactCards);
  const onInsertArtifactCardIntoSequenceRef = React.useRef(
    onInsertArtifactCardIntoSequence,
  );
  const expandedSequenceIdRef = React.useRef(expandedSequenceId);
  const openSpreadRef = React.useRef<OpenSpreadSnapshot | null>(null);
  const onViewportZoomChangeRef = React.useRef(onViewportZoomChange);
  const onStatsChangeRef = React.useRef(onStatsChange);
  const panByRef = React.useRef(panBy);
  const scheduleViewportRef = React.useRef(scheduleViewport);
  const flushPanRef = React.useRef(flushPan);
  const dragProgressActiveRef = React.useRef(false);
  const screenToWorldRef = React.useRef(screenToWorld);
  const commitSelectionRef = React.useRef<
    (next: { cardIds?: Iterable<string>; pipeIds?: Iterable<string> }) => void
  >(() => {});
  const toggleCardSelectionRef = React.useRef<(cardId: string) => void>(
    () => {},
  );
  const clearSelectionRef = React.useRef<() => void>(() => {});
  const startStackTucksRef = React.useRef<
    (joins: readonly StackTuckJoin[]) => void
  >(() => {});
  const gestureListenersRef = React.useRef<GestureListeners | null>(null);
  const dragFrameRef = React.useRef(0);
  const mountedRef = React.useRef(true);

  const runEffect = React.useCallback(
    (
      effect: CellCanvasInteractionEffect,
      dispatchAction: React.Dispatch<CellCanvasInteractionAction>,
    ) => {
      switch (effect.kind) {
        case "attachWindowGesture": {
          detachGestureListeners(gestureListenersRef);
          if (effect.gesture === "pinch") {
            const pointerIds = effect.pointerIds;
            const move = (event: PointerEvent) => {
              if (!pointerIds.includes(event.pointerId)) return;
              dispatchAction({
                kind: "pinchMove",
                pointerId: event.pointerId,
                clientPoint: { x: event.clientX, y: event.clientY },
              });
            };
            const up = (event: PointerEvent) => {
              if (!pointerIds.includes(event.pointerId)) return;
              dispatchAction({
                kind: "pinchEnd",
                pointerId: event.pointerId,
                isCancel: event.type === "pointercancel",
              });
            };
            // The second finger can land on a grip that stops bubbling.
            gestureListenersRef.current = { move, up, capture: true };
            window.addEventListener("pointermove", move, true);
            window.addEventListener("pointerup", up, true);
            window.addEventListener("pointercancel", up, true);
            return;
          }
          const pointerId = effect.pointerId;
          const move = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return;
            const clientPoint = { x: event.clientX, y: event.clientY };
            if (effect.gesture === "touchPress") {
              dispatchAction({
                kind: "touchPressMove",
                pointerId,
                clientPoint,
              });
              return;
            }
            if (effect.gesture === "pan") {
              dispatchAction({ kind: "panMove", pointerId, clientPoint });
              return;
            }
            const worldPoint = screenToWorldRef.current(
              event.clientX,
              event.clientY,
            );
            if (effect.gesture === "marquee") {
              const routedPipes = selectablePathsRef.current;
              if (!routedPipes) return;
              dispatchAction({
                kind: "marqueeMove",
                pointerId,
                worldPoint,
                foregroundCards: foregroundCardsRef.current,
                routedPipes,
              });
              return;
            }
            if (effect.gesture === "drag") {
              dispatchAction({
                kind: "dragMove",
                pointerId,
                clientPoint,
                worldPoint,
                now: performance.now(),
                openSpread: openSpreadRef.current,
                canMergeArtifactCards: canMergeArtifactCardsRef.current ?? null,
              });
              return;
            }
            dispatchAction({
              kind: "connectMove",
              pointerId,
              cursor: worldPoint,
              now: performance.now(),
              cards: graphRef.current.cards,
              surfaces: surfaceByIdRef.current,
              punched: punchedRef.current,
              canConnect: onCanConnectRef.current,
            });
          };
          const up = (event: PointerEvent) => {
            if (event.pointerId !== pointerId) return;
            if (effect.gesture === "touchPress") {
              dispatchAction({
                kind: "touchPressEnd",
                pointerId,
                isCancel: event.type === "pointercancel",
                now: performance.now(),
              });
              return;
            }
            if (effect.gesture === "pan") {
              dispatchAction({ kind: "panEnd", pointerId });
              return;
            }
            if (effect.gesture === "marquee" || effect.gesture === "drag") {
              if (event.type !== "pointerup") {
                dispatchAction({ kind: "cancelGesture" });
                return;
              }
              // A fast release may arrive before the last move.
              move(event);
              if (effect.gesture === "marquee") {
                dispatchAction({ kind: "marqueeEnd", pointerId });
                return;
              }
              dispatchAction({
                kind: "dragUp",
                pointerId,
                now: performance.now(),
              });
              return;
            }
            if (event.type !== "pointercancel") move(event);
            dispatchAction({
              kind: "connectEnd",
              cards: graphRef.current.cards,
              surfaces: surfaceByIdRef.current,
              punched: punchedRef.current,
              pointerId,
              clientPoint: { x: event.clientX, y: event.clientY },
              isCancel: event.type === "pointercancel",
            });
          };
          // A pan can inherit the finger still captured by a resize grip.
          const capture = effect.gesture === "pan";
          gestureListenersRef.current = { move, up, capture };
          window.addEventListener("pointermove", move, capture);
          window.addEventListener("pointerup", up, capture);
          window.addEventListener("pointercancel", up, capture);
          if (effect.gesture === "marquee")
            window.addEventListener("lostpointercapture", up);
          return;
        }
        case "detachWindowGesture":
          detachGestureListeners(gestureListenersRef);
          flushPanRef.current(true);
          return;
        case "scheduleDragFrame": {
          const schedule = () => {
            if (!mountedRef.current || dragFrameRef.current !== 0) return;
            dragFrameRef.current = requestAnimationFrame(tick);
          };
          const tick = () => {
            dragFrameRef.current = 0;
            if (!mountedRef.current || deferWhileFeedbackFrozen(schedule))
              return;
            const index = indexRef.current;
            if (!index) return;
            dispatchAction({
              kind: "dragTick",
              now: performance.now(),
              index,
            });
          };
          schedule();
          return;
        }
        case "cancelDragFrame":
          cancelDragFrame(dragFrameRef);
          return;
        case "panViewportBy":
          panByRef.current(effect.dx, effect.dy);
          return;
        case "setViewport":
          scheduleViewportRef.current(effect.viewport);
          return;
        case "setStoreMarquee":
          store.setMarquee(effect.rect);
          return;
        case "previewSelection":
        case "finishMarquee": {
          // A fold or isolation can hide cards and turn a previously
          // selectable pipe into a boundary pipe during the marquee.
          const held = effect.selection ?? store.getSelection();
          const visible = {
            cardIds: [...held.cardIds].filter(
              (id) =>
                indexRef.current?.cardsById.has(id) && !mutedCardIds?.has(id),
            ),
            pipeIds: [...held.pipeIds].filter((id) =>
              selectablePathsRef.current?.has(id),
            ),
          };
          if (effect.kind === "previewSelection") {
            store.previewSelection(visible);
          } else {
            commitSelectionRef.current(visible);
            store.setMarquee(null);
            store.previewSelection(null);
          }
          return;
        }
        case "commitSelection":
          commitSelectionRef.current(effect.selection);
          return;
        case "toggleCardSelection":
          toggleCardSelectionRef.current(effect.cardId);
          return;
        case "clearSelection":
          clearSelectionRef.current();
          return;
        case "invokePaneClick":
          onPaneClickRef.current?.();
          return;
        case "setStoreDraggingCards":
          store.setDraggingCards(effect.cardIds);
          return;
        case "notifyDragProgress":
          dragProgressActiveRef.current = effect.moves !== null;
          onDragCardsProgressRef.current?.(effect.moves);
          return;
        case "commitMoveCards":
          if (effect.membership)
            onMoveCardsRef.current?.(effect.moves, effect.membership);
          else onMoveCardsRef.current?.(effect.moves);
          return;
        case "setMergeTarget":
        case "setSpreadInsertTarget":
          return;
        case "startStackTucks":
          startStackTucksRef.current(effect.joins);
          return;
        case "commitMergeArtifactCards":
          if (
            !canMergeArtifactCardsRef.current?.(
              effect.cardId,
              effect.targetCardId,
            )
          )
            return;
          onMergeArtifactCardsRef.current?.(
            effect.cardId,
            effect.targetCardId,
            "target-first",
          );
          return;
        case "commitInsertArtifactCardIntoSequence":
          if (
            !canMergeArtifactCardsRef.current?.(
              effect.cardId,
              effect.spreadCardId,
            )
          )
            return;
          onInsertArtifactCardIntoSequenceRef.current?.(
            effect.cardId,
            effect.spreadCardId,
            effect.insertIndex,
          );
          return;
        case "setStoreResizingCard":
          store.setResizingCard(effect.cardId);
          return;
        case "commitResizeCard":
          onResizeCardRef.current?.(effect.commit);
          return;
        case "setStoreActivePortKey":
          store.setActivePortKey(effect.key);
          return;
        case "commitConnect":
          onConnectRef.current?.(effect.ends);
          return;
        case "openPortChooser":
          // Without `onConnect` the chooser could lay nothing.
          if (!editableRef.current || !onConnectRef.current) return;
          swallowTapClick();
          setPortChooserAt({ cardId: effect.cardId, portKey: effect.portKey });
          return;
        case "notifyConnectDropEmpty":
          lastDropEmptyRef.current = effect.event;
          if (window.__cellCanvas) {
            window.__cellCanvas.lastConnectDropEmpty = effect.event;
          }
          onConnectDropEmptyRef.current?.(effect.event);
          return;
        default: {
          const exhaustive: never = effect;
          return exhaustive;
        }
      }
    },
    [mutedCardIds, store],
  );

  const [interaction, dispatch] = useEffectReducer(
    cellCanvasInteractionReducer,
    createInitialCellCanvasInteractionState,
    runEffect,
    { flush: "sync" },
  );

  const phase = interaction.phase;
  const resizePreview = phase.kind === "resizingCard" ? phase.preview : null;
  const drag = phase.kind === "draggingCards" ? phase : null;
  const dragIds = drag?.session.movingCardIds;
  // Isolation can change between pointer events. Cancel the whole move if
  // any of the cards picked up together has left the active graph.
  React.useLayoutEffect(() => {
    if (!dragIds || !mutedCardIds?.size) return;
    for (const id of dragIds) {
      if (mutedCardIds.has(id)) {
        dispatch({ kind: "cancelGesture" });
        return;
      }
    }
  }, [dispatch, dragIds, mutedCardIds]);

  const movingCardIds = drag?.movedBeyondClick
    ? drag.session.movingCardIds
    : EMPTY_ID_SET;
  const draggedCardId = drag?.movedBeyondClick ? drag.anchorCardId : null;
  const dragFrame = interaction.dragFrame;
  const wiring = React.useMemo(
    () =>
      phase.kind === "connectingPipe"
        ? {
            fromCardId: phase.fromCardId,
            fromPort: phase.fromPort,
            cursor: phase.cursor,
            target: phase.target,
            ghost: phase.ghost,
          }
        : null,
    [phase],
  );
  const mergeTarget =
    drag &&
    drag.mergeTargetId !== null &&
    !mutedCardIds?.has(drag.mergeTargetId)
      ? { cardId: drag.mergeTargetId, itemCount: drag.mergeItemCount }
      : null;
  const rerouteCount = interaction.rerouteCount;
  const lastConnectDropEmpty = interaction.lastConnectDropEmpty;
  // A mouse pan, or Space or the Hand tool waiting for one: a cover over the
  // cards takes the press and shows the hand.
  const mousePanning = phase.kind === "panning" && !phase.touch;
  const panCover = mousePanning || handTool || interaction.spaceHeld;

  const effectiveGraph = React.useMemo<CellGraph>(() => {
    if (!resizePreview) return graph;
    let changed = false;
    const cards = graph.cards.map((card) => {
      if (card.id !== resizePreview.cardId) return card;
      if (
        card.widthCells === resizePreview.widthCells &&
        card.heightCells === resizePreview.heightCells
      ) {
        return card;
      }
      changed = true;
      return {
        ...card,
        widthCells: resizePreview.widthCells,
        heightCells: resizePreview.heightCells,
      };
    });
    return changed ? { ...graph, cards } : graph;
  }, [graph, resizePreview]);

  const remoteCardPositions = useRemoteCellDrag(
    effectiveGraph.cards,
    remotePeers,
    movingCardIds,
    remoteDragScope,
  );

  const viewportApi = React.useMemo<CellViewportApi>(
    () => ({
      viewport,
      screenToWorld,
      worldToScreen,
      zoomAtCenter,
      zoomBy,
      fitRect,
      viewAt,
    }),
    [
      viewport,
      screenToWorld,
      worldToScreen,
      zoomAtCenter,
      zoomBy,
      fitRect,
      viewAt,
    ],
  );

  const { backdropCards, foregroundCards } = React.useMemo(() => {
    const frames: CellCardModel[] = [];
    const notes: CellCardModel[] = [];
    const foreground: CellCardModel[] = [];
    for (const card of effectiveGraph.cards) {
      const kind = surfaceById[card.id]?.kind;
      if (kind === "graph" && !isFolded(card.id, surfaceById, namedGraphs)) {
        frames.push(card);
      } else if (kind === "annotation") {
        notes.push(card);
      } else {
        foreground.push(card);
      }
    }
    // A frame created around an existing note must leave it clickable.
    return {
      backdropCards: [...frames, ...notes],
      foregroundCards: foreground,
    };
  }, [effectiveGraph.cards, surfaceById, namedGraphs]);

  const selectableCards = React.useMemo(
    () =>
      foregroundCards.filter(
        (card) => !card.originSource && !mutedCardIds?.has(card.id),
      ),
    [foregroundCards, mutedCardIds],
  );

  const canMerge = React.useMemo(() => {
    if (!editable || !canMergeArtifactCards) return;
    const ids = new Set(selectableCards.map(({ id }) => id));
    return (source: string, target: string) =>
      ids.has(source) &&
      ids.has(target) &&
      canMergeArtifactCards(source, target);
  }, [editable, canMergeArtifactCards, selectableCards]);

  // A capsule's sockets represent real endpoints inside the group. Expand to
  // rewire them, so a synthetic endpoint never enters the authored document.
  const canWire = React.useCallback(
    (ends: CellConnectionEnds) => {
      for (const id of [ends.sourceCardId, ends.targetCardId]) {
        if (mutedCardIds?.has(id) || isFolded(id, surfaceById, namedGraphs))
          return false;
      }
      return onCanConnect?.(ends) ?? true;
    },
    [mutedCardIds, namedGraphs, onCanConnect, surfaceById],
  );

  const [geometryCache] = React.useState(createCanvasGeometryCache);
  const restingRoutes = React.useMemo(
    () =>
      geometryCache.computeRoutes(
        foregroundCards,
        effectiveGraph.pipes,
        punched,
        routing,
      ),
    [geometryCache, foregroundCards, effectiveGraph.pipes, punched, routing],
  );
  const docking = restingRoutes.docking;
  const restingLayout = restingRoutes.layout;

  const index = React.useMemo(() => {
    const raw = indexGraph(effectiveGraph, surfaceById);
    const connectedPortIdsByCardId = geometryCache.stabilizePorts(
      raw.connectedPortIdsByCardId,
    );
    return connectedPortIdsByCardId === raw.connectedPortIdsByCardId
      ? raw
      : { ...raw, connectedPortIdsByCardId };
  }, [geometryCache, effectiveGraph, surfaceById]);

  React.useLayoutEffect(() => {
    geometryCache.commit(restingRoutes, index.connectedPortIdsByCardId);
  }, [geometryCache, restingRoutes, index.connectedPortIdsByCardId]);

  const resting = React.useMemo(
    () =>
      restingScene(
        effectiveGraph,
        index,
        restingLayout,
        docking.seamPipeIds,
        movingCardIds,
        punched,
      ),
    [
      effectiveGraph,
      index,
      restingLayout,
      docking.seamPipeIds,
      movingCardIds,
      punched,
    ],
  );

  const obstacles = React.useMemo(
    () =>
      look.pipe === "curves"
        ? foregroundCards
            .filter((card) => !movingCardIds.has(card.id))
            .map(cardWorldRect)
        : null,
    [look.pipe, foregroundCards, movingCardIds],
  );
  const drawRoutes = React.useCallback(
    (pipes: readonly StagePipe[]) => {
      if (!obstacles) return pipes;
      return pipes.map((pipe) => ({
        ...pipe,
        points: curveConnection(pipe.points, obstacles, punched),
      }));
    },
    [obstacles, punched],
  );
  const restingPipes = React.useMemo(
    () => drawRoutes(resting.pipes),
    [drawRoutes, resting.pipes],
  );
  const movingPipes = React.useMemo(
    () => drawRoutes(dragFrame?.movingPipes ?? EMPTY_PIPES),
    [drawRoutes, dragFrame?.movingPipes],
  );
  const channels = React.useMemo(
    () => splitPipeChannels(restingPipes),
    [restingPipes],
  );
  // A branch owns its own controls and marquee target. No single edge owns
  // a shared run, so picking it opens the list of destinations instead.
  const drawnPaths = React.useMemo<CellPipePaths>(() => {
    if (!obstacles && !channels.branches.size) return restingLayout.pipes;
    const paths = new Map<string, { points: readonly WorldPoint[] }>(
      obstacles
        ? restingPipes.map((pipe) => [pipe.id, pipe] as const)
        : restingLayout.pipes,
    );
    for (const [id, points] of channels.branches) paths.set(id, { points });
    return paths;
  }, [obstacles, channels, restingPipes, restingLayout.pipes]);

  // Card selection changes the paint without invalidating hit paths or pills.
  const mutedPipeIds = React.useMemo(() => {
    if (!mutedCardIds?.size) return EMPTY_ID_SET;
    const ids = new Set<string>();
    for (const { id, sourceCardId, targetCardId } of effectiveGraph.pipes) {
      if (mutedCardIds.has(sourceCardId) || mutedCardIds.has(targetCardId))
        ids.add(id);
    }
    return ids.size ? ids : EMPTY_ID_SET;
  }, [effectiveGraph.pipes, mutedCardIds]);

  const activePipeIds = React.useMemo(() => {
    if (!selection.pipeIds.size && !hoveredPipeId && !inspectedPipeId)
      return EMPTY_ID_SET;
    const ids = new Set<string>();
    for (const { id } of effectiveGraph.pipes) {
      if (mutedPipeIds.has(id)) continue;
      if (
        id === hoveredPipeId ||
        id === inspectedPipeId ||
        selection.pipeIds.has(id)
      )
        ids.add(id);
    }
    return ids.size ? ids : EMPTY_ID_SET;
  }, [
    effectiveGraph.pipes,
    mutedPipeIds,
    selection.pipeIds,
    hoveredPipeId,
    inspectedPipeId,
  ]);

  const highlightedPipeIds = React.useMemo(() => {
    if (channelMenu) {
      return new Set(hoveredPipeId ? [hoveredPipeId] : channelMenu.pipeIds);
    }
    if (!selection.cardIds.size && !hoveredPipeId) return activePipeIds;
    const { highlighted } = pipeEmphasis(
      effectiveGraph.pipes,
      surfaceById,
      selection.cardIds,
      selection.pipeIds,
      hoveredPipeId,
      inspectedPipeId,
      mutedCardIds,
    );
    return highlighted.size ? highlighted : EMPTY_ID_SET;
  }, [
    activePipeIds,
    channelMenu,
    effectiveGraph.pipes,
    hoveredPipeId,
    inspectedPipeId,
    mutedCardIds,
    selection.cardIds,
    selection.pipeIds,
    surfaceById,
  ]);
  const selectablePaths = React.useMemo(
    () =>
      wholePipeIds || mutedPipeIds.size
        ? new Map(
            [...drawnPaths].filter(
              ([id]) =>
                !mutedPipeIds.has(id) &&
                (!wholePipeIds || wholePipeIds.has(id)),
            ),
          )
        : drawnPaths,
    [drawnPaths, mutedPipeIds, wholePipeIds],
  );

  const pipeAttachments = React.useMemo(
    () =>
      solvePipeAttachmentAnchors({
        cards: foregroundCards,
        pipes: effectiveGraph.pipes,
        routedPipes: drawnPaths,
        dockedJoins: docking.dockedJoins,
        resolveColor: resolvePortColor,
        activePipeIds,
      }),
    [
      activePipeIds,
      foregroundCards,
      effectiveGraph.pipes,
      drawnPaths,
      docking.dockedJoins,
    ],
  );

  const visibleDockedJoins = React.useMemo<readonly CellDockedJoin[]>(() => {
    if (!movingCardIds.size && !mutedPipeIds.size) return docking.dockedJoins;
    return docking.dockedJoins.filter(
      (join) =>
        !mutedPipeIds.has(join.pipeId) &&
        !movingCardIds.has(join.sourceCardId) &&
        !movingCardIds.has(join.targetCardId),
    );
  }, [docking.dockedJoins, movingCardIds, mutedPipeIds]);

  const visiblePipeAttachments = React.useMemo(() => {
    if (!movingCardIds.size && !mutedPipeIds.size) return pipeAttachments;
    return pipeAttachments.filter(
      (att) =>
        !mutedPipeIds.has(att.pipeId) &&
        (!movingCardIds.size || !resting.attachedPipeIds.has(att.pipeId)),
    );
  }, [pipeAttachments, movingCardIds, resting.attachedPipeIds, mutedPipeIds]);

  // Refs synced in layout effect keep gesture handlers stable and prevent
  // 60fps parent re-renders.
  React.useLayoutEffect(() => {
    graphRef.current = effectiveGraph;
    surfaceByIdRef.current = surfaceById;
    namedGraphsRef.current = namedGraphs;
    foregroundCardsRef.current = selectableCards;
    indexRef.current = index;
    dockingRef.current = docking;
    layoutRef.current = restingLayout;
    selectablePathsRef.current = selectablePaths;
    routingRef.current = routing;
    viewportRef.current = viewport;
    rerouteRef.current = rerouteCount;
    draggedRef.current = draggedCardId;
    editableRef.current = editable;
    punchedRef.current = punched;
    stackLookRef.current = {
      stackStyle: look.stackStyle,
      corners: look.corners,
    };
    lastDropEmptyRef.current = lastConnectDropEmpty;
    panByRef.current = panBy;
    scheduleViewportRef.current = scheduleViewport;
    flushPanRef.current = flushPan;
    screenToWorldRef.current = screenToWorld;

    onMoveCardsRef.current = onMoveCards;
    canAssignToGraphRef.current = canAssignToGraph;
    onDragCardsProgressRef.current = onDragCardsProgress;
    onGestureActiveChangeRef.current = onGestureActiveChange;
    onSpreadGestureActiveChangeRef.current = onSpreadGestureActiveChange;
    onResizeCardRef.current = onResizeCard;
    onCanConnectRef.current = canWire;
    onConnectRef.current = onConnect;
    onConnectDropEmptyRef.current = onConnectDropEmpty;
    onRemoveCardsRef.current = onRemoveCards;
    onRemovePipesRef.current = onRemovePipes;
    onSelectionChangeRef.current = onSelectionChange;
    onPaneClickRef.current = onPaneClick;
    onSelectEdgeAttachmentRef.current = onSelectEdgeAttachment;
    canMergeArtifactCardsRef.current = canMerge;
    onMergeArtifactCardsRef.current = onMergeArtifactCards;
    onInsertArtifactCardIntoSequenceRef.current =
      onInsertArtifactCardIntoSequence;
    expandedSequenceIdRef.current = expandedSequenceId;
    onViewportZoomChangeRef.current = onViewportZoomChange;
    onStatsChangeRef.current = onStatsChange;
  });

  // A gesture in flight holds the draft autosave: report each idle<->active
  // flip once, through a ref so a new callback identity never re-fires it.
  const gestureActiveRef = React.useRef(false);

  React.useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      detachGestureListeners(gestureListenersRef);
      flushPanRef.current(false);
      cancelDragFrame(dragFrameRef);
      if (dragProgressActiveRef.current) {
        dragProgressActiveRef.current = false;
        onDragCardsProgressRef.current?.(null);
      }
      if (gestureActiveRef.current) {
        gestureActiveRef.current = false;
        onGestureActiveChangeRef.current?.(false);
      }
    };
  }, []);

  const gestureActive = phase.kind !== "idle";
  React.useEffect(() => {
    if (gestureActive === gestureActiveRef.current) return;
    gestureActiveRef.current = gestureActive;
    onGestureActiveChangeRef.current?.(gestureActive);
  }, [gestureActive]);

  const handleSpreadGestureActiveChange = React.useCallback(
    (active: boolean) => {
      onSpreadGestureActiveChangeRef.current?.(active);
    },
    [],
  );

  const commitSelection = React.useCallback(
    (next: { cardIds?: Iterable<string>; pipeIds?: Iterable<string> }) => {
      const before = store.getSelection();
      const nextCards = new Set(next.cardIds ?? []);
      const nextPipes = new Set(next.pipeIds ?? []);
      if (
        setsEqual(before.cardIds, nextCards) &&
        setsEqual(before.pipeIds, nextPipes)
      ) {
        return;
      }
      store.setSelection({ cardIds: nextCards, pipeIds: nextPipes });
      onSelectionChangeRef.current?.(store.getSelection());
    },
    [store],
  );

  const toggleCardSelection = React.useCallback(
    (cardId: string) => {
      store.toggleCardSelection(cardId);
      onSelectionChangeRef.current?.(store.getSelection());
    },
    [store],
  );

  const clearSelection = React.useCallback(() => {
    const before = store.getSelection();
    if (before.cardIds.size === 0 && before.pipeIds.size === 0) return;
    store.clearSelection();
    onSelectionChangeRef.current?.(store.getSelection());
  }, [store]);

  // Safari's own pinch: iOS and macOS Safari raise `gesture*` events for two
  // fingers or a trackpad pinch. Cancel their default page zoom on the canvas.
  // A touch screen's pinch already reaches the camera as two pointers.
  // A Mac trackpad's may arrive only as these events, so on a device without
  // touch points they drive the camera around the fingers — unless the same
  // pinch also sends Ctrl-wheel, which the wheel zoom already follows.
  React.useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    type SafariGesture = Event & {
      scale: number;
      clientX: number;
      clientY: number;
    };
    const trackpad = navigator.maxTouchPoints === 0;
    let start: { zoom: number; world: WorldPoint } | null = null;
    let ctrlWheelAt = Number.NEGATIVE_INFINITY;
    const onWheel = (event: WheelEvent) => {
      if (event.ctrlKey) ctrlWheelAt = event.timeStamp;
    };
    const onStart = (event: Event) => {
      event.preventDefault();
      if (!trackpad) return;
      const { clientX, clientY } = event as SafariGesture;
      // A native pinch starts from the frame under the fingers, not from the
      // destination of a wheel ease still in flight.
      const view = takeOver();
      start = {
        zoom: view.zoom,
        world: screenToWorld(clientX, clientY),
      };
    };
    const onChange = (event: Event) => {
      event.preventDefault();
      if (!start || event.timeStamp - ctrlWheelAt < 200) return;
      const { scale, clientX, clientY } = event as SafariGesture;
      const box = root.getBoundingClientRect();
      viewAt(
        start.world.x,
        start.world.y,
        start.zoom * scale,
        clientX - box.left,
        clientY - box.top,
      );
    };
    const onEnd = (event: Event) => {
      event.preventDefault();
      start = null;
    };
    const listeners = [
      ["gesturestart", onStart],
      ["gesturechange", onChange],
      ["gestureend", onEnd],
    ] as const;
    root.addEventListener("wheel", onWheel, { capture: true, passive: true });
    for (const [kind, listener] of listeners) {
      root.addEventListener(kind, listener, { passive: false });
    }
    return () => {
      root.removeEventListener("wheel", onWheel, { capture: true });
      for (const [kind, listener] of listeners) {
        root.removeEventListener(kind, listener);
      }
    };
  }, [screenToWorld, takeOver, viewAt]);

  // Sync controlled selection props into store without re-emitting onSelectionChange.
  React.useEffect(() => {
    if (selectedCardIds === undefined && selectedPipeIds === undefined) return;
    const current = store.getSelection();
    const nextCards = selectedCardIds ?? current.cardIds;
    const nextPipes = selectedPipeIds ?? current.pipeIds;
    if (
      setsEqual(current.cardIds, nextCards) &&
      setsEqual(current.pipeIds, nextPipes)
    ) {
      return;
    }
    store.setSelection({ cardIds: nextCards, pipeIds: nextPipes });
  }, [selectedCardIds, selectedPipeIds, store]);

  // Sync remote peers into the per-card interaction store.
  React.useEffect(() => {
    store.setRemotePeers(remotePeers);
  }, [remotePeers, store]);

  const fitGraph = React.useCallback(
    (
      paddingRatio?: number,
      maxZoom?: number,
      minZoom?: number,
      motion?: ViewportMotion,
    ) => {
      fitRect(
        cellGraphBounds(graphRef.current.cards),
        paddingRatio,
        maxZoom,
        minZoom,
        motion,
      );
    },
    [fitRect],
  );

  const fitCards = React.useCallback(
    (
      cardIds: readonly string[],
      paddingRatio?: number,
      maxZoom?: number,
      motion?: ViewportMotion,
    ) => {
      const idSet = new Set(cardIds);
      const subset = graphRef.current.cards.filter((card) =>
        idSet.has(card.id),
      );
      const shown = subset.length > 0 ? subset : graphRef.current.cards;
      fitRect(cellGraphBounds(shown), paddingRatio, maxZoom, undefined, motion);
    },
    [fitRect],
  );

  const hasAutoFittedRef = React.useRef(false);
  React.useLayoutEffect(() => {
    if (!autoFitOnMount || hasAutoFittedRef.current) return;
    if (effectiveGraph.cards.length === 0) return;
    hasAutoFittedRef.current = true;
    fitRect(cellGraphBounds(effectiveGraph.cards));
  }, [autoFitOnMount, effectiveGraph.cards, fitRect]);

  const openPortChooser = React.useCallback((cardId: string) => {
    if (!editableRef.current) return;
    setPortChooserAt({ cardId, portKey: null });
  }, []);

  /**
   * The chooser's "New node for…": what a drag released on empty canvas
   * reports, with the release point set beside the card on the port's side —
   * right of an output, a node's width left of an input — so the new node
   * lands next to the card it wires to.
   */
  const addNodeFromChooser = React.useCallback(
    (cardId: string, port: CellPort) => {
      setPortChooserAt(null);
      const card = graphRef.current.cards.find(({ id }) => id === cardId);
      if (!card) return;
      const anchor = portAnchorCenter(card, port, punchedRef.current);
      const gap = CHOOSER_NODE_GAP_CELLS * CELL_SIZE;
      const worldPoint = {
        x:
          port.direction === "output"
            ? (card.col + card.widthCells) * CELL_SIZE + gap
            : card.col * CELL_SIZE - gap - DEFAULT_NODE_WIDTH,
        y: anchor.y,
      };
      const direction = port.direction === "output" ? "downstream" : "upstream";
      const event: CellConnectDropEmptyEvent = {
        slot: nearestFreeRect(
          skeletonRectForDrop(worldPoint, direction, punchedRef.current),
          graphRef.current.cards.filter(
            ({ id }) => !isBackdropCard(id, surfaceByIdRef.current),
          ),
        ),
        sourceCardId: card.id,
        sourcePortId: port.id,
        direction,
        worldPoint,
        targetCell: {
          col: Math.floor(worldPoint.x / CELL_SIZE),
          row: Math.floor(worldPoint.y / CELL_SIZE),
        },
        clientPoint: worldToScreen(worldPoint),
        trigger: "chooser",
      };
      lastDropEmptyRef.current = event;
      if (window.__cellCanvas) window.__cellCanvas.lastConnectDropEmpty = event;
      onConnectDropEmptyRef.current?.(event);
    },
    [worldToScreen],
  );

  /**
   * Lays a chosen pipe the way a drag's drop does, then shows it: a far end
   * off screen brings both ends into view, or, when no zoom fits both, the far
   * end alone at the zoom the person had.
   */
  const connectFromChooser = React.useCallback(
    (ends: CellConnectionEnds) => {
      setPortChooserAt(null);
      onConnectRef.current?.(ends);
      const box = containerRef.current?.getBoundingClientRect();
      if (!box) return;
      const onScreen = (card: CellCardModel) => {
        const topLeft = worldToScreen({
          x: card.col * CELL_SIZE,
          y: card.row * CELL_SIZE,
        });
        const bottomRight = worldToScreen({
          x: (card.col + card.widthCells) * CELL_SIZE,
          y: (card.row + card.heightCells) * CELL_SIZE,
        });
        return (
          topLeft.x >= box.left &&
          topLeft.y >= box.top &&
          bottomRight.x <= box.right &&
          bottomRight.y <= box.bottom
        );
      };
      const pipeEnds = graphRef.current.cards.filter(
        (card) =>
          card.id === ends.sourceCardId || card.id === ends.targetCardId,
      );
      const offScreen = pipeEnds.find((card) => !onScreen(card));
      if (!offScreen) return;
      const { zoom } = getViewport();
      fitCards(
        [ends.sourceCardId, ends.targetCardId],
        undefined,
        undefined,
        "glide",
      );
      // The fit above only schedules an animated move, so the ends are judged
      // against where the camera is headed, not the frame still on screen.
      const destination = getViewport();
      const onScreenAtDestination = (card: CellCardModel) =>
        card.col * CELL_SIZE * destination.zoom + destination.x >= 0 &&
        card.row * CELL_SIZE * destination.zoom + destination.y >= 0 &&
        (card.col + card.widthCells) * CELL_SIZE * destination.zoom +
          destination.x <=
          box.width &&
        (card.row + card.heightCells) * CELL_SIZE * destination.zoom +
          destination.y <=
          box.height;
      if (pipeEnds.every(onScreenAtDestination)) return;
      viewAt(
        (offScreen.col + offScreen.widthCells / 2) * CELL_SIZE,
        (offScreen.row + offScreen.heightCells / 2) * CELL_SIZE,
        zoom,
        undefined,
        undefined,
        "glide",
      );
    },
    [fitCards, getViewport, viewAt, worldToScreen],
  );

  const handle = React.useMemo<CellCanvasHandle>(
    () => ({
      viewportHandle: {
        getViewport: () => ({ ...viewportRef.current }),
        isMoving: () => {
          const current = viewportRef.current;
          const target = getViewport();
          return (
            current.x !== target.x ||
            current.y !== target.y ||
            current.zoom !== target.zoom
          );
        },
        fitBounds: (bounds, paddingRatio, maxZoom) =>
          fitRect(bounds, paddingRatio, maxZoom),
        screenToWorld,
        worldToScreen,
        zoomBy,
      },
      fitGraph,
      fitCards,
      zoomAtCenter,
      zoomBy,
      zoomIn,
      zoomOut,
      resetZoom,
      viewAt,
      viewCenter,
      cancelGesture: () => dispatch({ kind: "cancelGesture" }),
      isMarqueeActive: () => store.getMarquee() !== null,
      openPortChooser,
    }),
    [
      openPortChooser,
      store,
      dispatch,
      fitCards,
      fitGraph,
      fitRect,
      getViewport,
      resetZoom,
      screenToWorld,
      viewAt,
      viewCenter,
      worldToScreen,
      zoomAtCenter,
      zoomBy,
      zoomIn,
      zoomOut,
    ],
  );

  React.useEffect(() => {
    onHandleReady?.(handle);
    return () => {
      onHandleReady?.(null);
    };
  }, [handle, onHandleReady]);

  React.useEffect(() => {
    onViewportZoomChangeRef.current?.(viewport.zoom);
  }, [viewport.zoom]);

  React.useEffect(() => {
    onStatsChangeRef.current?.({
      cards: effectiveGraph.cards.length,
      pipes: effectiveGraph.pipes.length,
      deepCount: restingLayout.deepCount,
      reroutes: rerouteCount,
      draggedCardId,
    });
  }, [
    effectiveGraph.cards.length,
    effectiveGraph.pipes.length,
    restingLayout.deepCount,
    rerouteCount,
    draggedCardId,
  ]);

  const onPipeHover = React.useCallback(
    (pipeId: string | null) => {
      setHoveredPipeId(pipeId);
      store.setHoveredPipe(pipeId);
    },
    [store],
  );

  const onPipeSelect = React.useCallback(
    (id: string) => {
      commitSelection({ cardIds: [], pipeIds: [id] });
    },
    [commitSelection],
  );

  const inspectOrigin = React.useCallback(
    (pipeId: string, anchor: WorldPoint) => {
      onPipeSelect(pipeId);
      onSelectEdgeAttachmentRef.current?.(pipeId, anchor);
    },
    [onPipeSelect],
  );

  const onRemovePipeAttachment = React.useCallback(
    (pipeId: string) => {
      if (!editableRef.current) return;
      onRemovePipesRef.current?.([pipeId]);
      const currentPipes = new Set(store.getSelection().pipeIds);
      if (currentPipes.delete(pipeId)) {
        commitSelection({
          cardIds: store.getSelection().cardIds,
          pipeIds: currentPipes,
        });
      }
      setHoveredPipeId((hovered) => (hovered === pipeId ? null : hovered));
      store.setHoveredPipe(null);
    },
    [commitSelection, store],
  );

  const onRemoveSingleCard = React.useCallback(
    (cardId: string) => {
      if (!editableRef.current) return;
      onRemoveCardsRef.current?.([cardId]);
      const currentSelection = store.getSelection();
      const cardIds = new Set(currentSelection.cardIds);
      cardIds.delete(cardId);
      commitSelection({ cardIds, pipeIds: currentSelection.pipeIds });
      store.setHoveredCard(null);
    },
    [commitSelection, store],
  );

  /**
   * Starts a tuck for each card that is joining a stack, when motion is on:
   * each slides from `from` under `target` into back `slot`.
   */
  const startStackTucks = React.useCallback(
    (
      joins: readonly {
        card: CellCardModel;
        from: WorldPoint;
        target: CellCardModel;
        slot: number;
        surface: CellCardSurfaceData | undefined;
      }[],
    ) => {
      if (joins.length === 0 || !shouldAnimateMotion()) return;
      const { stackStyle, corners } = stackLookRef.current;
      const next = joins.map((join): StackTuck => {
        stackTuckSeqRef.current += 1;
        return {
          id: `tuck-${stackTuckSeqRef.current}`,
          cardId: join.card.id,
          from: join.from,
          fromWidthCells: join.card.widthCells,
          fromHeightCells: join.card.heightCells,
          to: cellToWorldOrigin(join.target.col, join.target.row),
          toWidthCells: join.target.widthCells,
          toHeightCells: join.target.heightCells,
          imageUrl:
            join.surface?.kind === "artifact"
              ? (join.surface.imageUrl ?? null)
              : null,
          slot: join.slot,
          stackStyle,
          corners,
        };
      });
      setStackTucks((current) => [...current, ...next]);
    },
    [],
  );
  const onStackTuckSettled = React.useCallback((id: string) => {
    setStackTucks((current) => current.filter((tuck) => tuck.id !== id));
  }, []);
  const tuckingCardIds = React.useMemo(
    () => new Set(stackTucks.map((tuck) => tuck.cardId)),
    [stackTucks],
  );
  /** `Stack N` on a flush run: every card after the first slides under it. */
  const mergeArtifactRun = (chosen: ArtifactMergeSuggestion) => {
    if (
      !chosen.cardIds.every(
        (id) =>
          id === chosen.targetCardId || canMerge?.(id, chosen.targetCardId),
      )
    )
      return;
    const anchor = index.cardsById.get(chosen.cardIds[0] ?? "");
    if (anchor) {
      const joins = [];
      for (const [position, id] of chosen.cardIds.slice(1).entries()) {
        const card = index.cardsById.get(id);
        if (!card) continue;
        joins.push({
          card,
          from: cellToWorldOrigin(card.col, card.row),
          target: anchor,
          slot: Math.min(position, 1),
          surface: surfaceById[id],
        });
      }
      startStackTucks(joins);
    }
    onMergeArtifactCardRun?.(chosen.cardIds, chosen.targetCardId);
  };

  React.useLayoutEffect(() => {
    commitSelectionRef.current = commitSelection;
    toggleCardSelectionRef.current = toggleCardSelection;
    clearSelectionRef.current = clearSelection;
    startStackTucksRef.current = startStackTucks;
  });

  /** A finger press as the reducer reads it: where, and the viewport now. */
  const touchDownAction = React.useCallback(
    (event: React.PointerEvent, cardId: string | null): CellTouchDownAction => {
      const rect = containerRef.current?.getBoundingClientRect();
      return {
        kind: "touchDown",
        pointerId: event.pointerId,
        isPrimary: event.isPrimary,
        clientPoint: { x: event.clientX, y: event.clientY },
        cardId,
        now: performance.now(),
        viewport: getViewport(),
        origin: { x: rect?.left ?? 0, y: rect?.top ?? 0 },
        minZoom: MIN_CELL_ZOOM,
        maxZoom: MAX_CELL_ZOOM,
      };
    },
    [getViewport],
  );

  const onCardPointerDown = React.useCallback(
    (cardId: string, event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.stopPropagation();
      const touch = isTouch(event);
      const card = event.currentTarget;
      // A finger on a control, an embedded viewer, or a body that scrolls,
      // header or plate, leaves the press to it; the card is still picked so
      // its controls wake.
      if (
        touch &&
        (closestInside(event.target, card, TOUCH_OWNED_SELECTOR) ||
          inScrollableRegion(event.target, card))
      ) {
        if (!store.getSelection().cardIds.has(cardId)) {
          commitSelectionRef.current({ cardIds: [cardId], pipeIds: [] });
        }
        return;
      }
      if (
        touch &&
        (!editableRef.current ||
          !closestInside(event.target, card, TOUCH_DRAG_HANDLE_SELECTOR))
      ) {
        // The plate, and a header that cannot move its card, is inert under
        // a finger: it taps or pans, never drags.
        dispatch(touchDownAction(event, cardId));
        return;
      }
      const indexAtPickup = indexRef.current;
      const docking = dockingRef.current;
      const layout = layoutRef.current;
      if (!indexAtPickup || !docking || !layout) return;
      const selectedCardIds = store.getSelection().cardIds;
      const isCapsule = (id: string) =>
        isFolded(id, surfaceByIdRef.current, namedGraphsRef.current);
      const containsCapsule =
        isCapsule(cardId) ||
        ((selectedCardIds.has(cardId) || event.shiftKey) &&
          [...selectedCardIds].some(isCapsule));
      dispatch({
        kind: "cardPointerDown",
        cardId,
        pointerId: event.pointerId,
        clientPoint: { x: event.clientX, y: event.clientY },
        worldPoint: screenToWorld(event.clientX, event.clientY),
        shiftKey: event.shiftKey,
        touch,
        now: touch ? performance.now() : undefined,
        asSecondFinger: touch ? touchDownAction(event, cardId) : undefined,
        wasSelectedBefore: selectedCardIds.has(cardId),
        selectedCardIds,
        editable: editableRef.current && !containsCapsule,
        graph: graphRef.current,
        surfaces: surfaceByIdRef.current,
        index: indexAtPickup,
        routing: routingRef.current,
        docking: {
          seamPipeIds: docking.seamPipeIds,
          routablePipes: docking.routablePipes,
        },
        layout,
        punched: punchedRef.current,
        openSpread: openSpreadRef.current,
        canMergeArtifactCards: canMergeArtifactCardsRef.current ?? null,
        hasMergeCallback: onMergeArtifactCardsRef.current !== undefined,
        hasInsertCallback:
          onInsertArtifactCardIntoSequenceRef.current !== undefined,
        canAssignToGraph: canAssignToGraphRef.current ?? null,
      });
    },
    [dispatch, screenToWorld, store, touchDownAction],
  );

  const onPortPointerDown = React.useCallback(
    (
      cardId: string,
      port: CellPort,
      event: React.PointerEvent<HTMLButtonElement>,
    ) => {
      if (event.button !== 0 || !editableRef.current) return;
      event.stopPropagation();
      dispatch({
        kind: "startConnect",
        pointerId: event.pointerId,
        fromCardId: cardId,
        fromPort: port,
        cursor: screenToWorld(event.clientX, event.clientY),
        cards: graphRef.current.cards,
        surfaces: surfaceByIdRef.current,
        punched: punchedRef.current,
        canConnect: onCanConnectRef.current,
        asSecondFinger: isTouch(event)
          ? touchDownAction(event, cardId)
          : undefined,
      });
    },
    [dispatch, screenToWorld, touchDownAction],
  );

  const onResizeStart = React.useCallback(
    (
      cardId: string,
      edge: CellResizeEdge,
      event: React.PointerEvent<HTMLDivElement>,
    ) => {
      if (!editableRef.current) return;
      const card = indexRef.current?.cardsById.get(cardId);
      if (!card) {
        dispatch({ kind: "cancelGesture" });
        return;
      }
      dispatch({
        kind: "startResize",
        card,
        edge,
        startWorld: screenToWorld(event.clientX, event.clientY),
        editable: true,
        asSecondFinger: isTouch(event)
          ? touchDownAction(event, cardId)
          : undefined,
      });
    },
    [dispatch, screenToWorld, touchDownAction],
  );

  const onResizeMove = React.useCallback(
    (
      cardId: string,
      edge: CellResizeEdge,
      event: React.PointerEvent<HTMLDivElement>,
    ) => {
      dispatch({
        kind: "resizeMove",
        cardId,
        edge,
        worldPoint: screenToWorld(event.clientX, event.clientY),
      });
    },
    [dispatch, screenToWorld],
  );

  const onResizeEnd = React.useCallback(
    (
      cardId: string,
      edge: CellResizeEdge,
      event: React.PointerEvent<HTMLDivElement>,
    ) => {
      if (!store.getCardState(cardId).resizing) return;
      if (event.type === "pointercancel") {
        dispatch({ kind: "cancelGesture" });
        return;
      }
      dispatch({
        kind: "resizeEnd",
        cardId,
        edge,
        worldPoint: screenToWorld(event.clientX, event.clientY),
      });
    },
    [dispatch, screenToWorld, store],
  );

  const onRootPointerDown = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0 && event.button !== 1 && event.button !== 2) {
        return;
      }
      if (isTouch(event)) {
        // Selection survives a finger pan; only a tap clears it.
        dispatch(touchDownAction(event, null));
        return;
      }
      const routedPipes = selectablePathsRef.current;
      if (!routedPipes) return;
      // The middle button would start the browser's autoscroll, and a drag
      // with either side button or Shift would select page text.
      if (event.button !== 0 || event.shiftKey) event.preventDefault();
      const held = store.getSelection();
      dispatch({
        kind: "canvasPress",
        pointerId: event.pointerId,
        button: event.button,
        shiftKey: event.shiftKey,
        handTool,
        clientPoint: { x: event.clientX, y: event.clientY },
        worldPoint: screenToWorld(event.clientX, event.clientY),
        held: {
          cardIds: [...held.cardIds],
          pipeIds: [...held.pipeIds].filter(
            (id) => !wholePipeIds || wholePipeIds.has(id),
          ),
        },
        foregroundCards: foregroundCardsRef.current,
        routedPipes,
      });
    },
    [dispatch, handTool, screenToWorld, store, touchDownAction, wholePipeIds],
  );

  // The middle and right buttons pan from anywhere on the canvas, a card's
  // own buttons included: they stop the presses they handle before the root
  // sees them, so these are taken on the way down. A text field keeps the
  // right button for the browser's own menu.
  const onRootPointerDownCapture = React.useCallback(
    (event: React.PointerEvent<HTMLDivElement>) => {
      if (isTouch(event)) return;
      if (event.button !== 1 && event.button !== 2) return;
      if (
        event.button === 2 &&
        event.target instanceof Element &&
        event.target.closest(NATIVE_MENU_SELECTOR)
      ) {
        return;
      }
      event.stopPropagation();
      onRootPointerDown(event);
    },
    [onRootPointerDown],
  );

  const wireDirection =
    wiring?.fromPort.direction === "input" ? "upstream" : "downstream";
  // The wire's drop card lands in `dropSlot` and is drawn `dropOffset` from
  // it while it glides there, like a dragged card over its landing outline.
  const dropGhost = wiring?.target ? null : (wiring?.ghost ?? null);
  const dropSlot = dropGhost?.slot ?? null;
  const dropOffset = React.useMemo(
    () =>
      dropGhost && {
        x: dropGhost.settle.current.x - dropGhost.slot.col * CELL_SIZE,
        y: dropGhost.settle.current.y - dropGhost.slot.row * CELL_SIZE,
      },
    [dropGhost],
  );
  const dropSocket = React.useMemo(() => {
    if (!dropSlot || !dropOffset) return null;
    const socket = skeletonSocket(dropSlot, wireDirection, punched);
    return { x: socket.x + dropOffset.x, y: socket.y + dropOffset.y };
  }, [dropSlot, dropOffset, wireDirection, punched]);

  const connectionPreview = React.useMemo<LiveConnectionPreview | null>(() => {
    if (!wiring) return null;
    const from = index.cardsById.get(wiring.fromCardId);
    if (!from) return null;
    const start = portAnchorCenter(from, wiring.fromPort, punched);
    const end = wiring.target?.centre ?? dropSocket ?? wiring.cursor;
    const sourcePort =
      wiring.fromPort.direction === "output"
        ? wiring.fromPort
        : (wiring.target?.port ?? wiring.fromPort);
    const side = portSide(wiring.fromPort);
    const points = previewPoints(start, side, end, punched);
    return {
      points: obstacles
        ? curveConnection(points, obstacles, punched, side === "left")
        : points,
      color: portColor(sourcePort),
      sequence: sourcePort.shape === "many",
      cursor: end,
    };
  }, [wiring, index, punched, dropSocket, obstacles]);

  // Space held turns a primary press into a pan. A field, a control Space
  // presses, or a dialog over the canvas keeps the key.
  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== " " || event.metaKey || event.ctrlKey) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable || target.closest(SPACE_OWNED_SELECTOR))
      ) {
        return;
      }
      event.preventDefault();
      if (!event.repeat) dispatch({ kind: "spaceDown" });
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === " ") dispatch({ kind: "spaceUp" });
    };
    const onBlur = () => {
      dispatch({ kind: "spaceUp" });
      dispatch({ kind: "cancelGesture" });
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", onBlur);
    };
  }, [dispatch]);

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        (target.isContentEditable ||
          target.closest(
            'input, textarea, select, [role="combobox"], [role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="dialog"], [role="alertdialog"]',
          ))
      ) {
        // A dialog over the canvas owns its keys. Deleting the card behind an
        // open dialog, or dropping its selection while the person presses
        // Escape to leave a field, is data loss the canvas cannot undo.
        return;
      }
      if (event.key === "Escape") {
        const active =
          phase.kind !== "idle" || gestureListenersRef.current !== null;
        dispatch({ kind: "cancelGesture" });
        if (active) {
          event.preventDefault();
          event.stopImmediatePropagation();
        }
        if (expandedSequenceIdRef.current) {
          // The open spread closes first; the card stays held.
          setExpandedSequenceId(null);
          return;
        }
        if (!active) clearSelection();
        return;
      }
      // F and Delete act on the committed selection, hidden by the preview.
      if (store.getMarquee()) return;
      if (
        (event.key === "f" || event.key === "F") &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey
      ) {
        // F opens the held card in the Stage, or the two held cards side by side.
        const held = [...store.getSelection().cardIds];
        const [first] = held;
        if (first === undefined || held.length > 2) return;
        if (!onOpenInStageRef.current) return;
        event.preventDefault();
        openCardsInStage(held);
        return;
      }
      if (event.key !== "Backspace" && event.key !== "Delete") return;
      if (!editableRef.current) return;
      const current = store.getSelection();
      if (current.pipeIds.size === 0 && current.cardIds.size === 0) return;
      event.preventDefault();
      if (current.pipeIds.size > 0) {
        const pipeIds = [...current.pipeIds];
        const removedSet = new Set(pipeIds);
        onRemovePipesRef.current?.(pipeIds);
        setHoveredPipeId((hovered) =>
          hovered && removedSet.has(hovered) ? null : hovered,
        );
        store.setHoveredPipe(null);
      }
      if (current.cardIds.size > 0) {
        onRemoveCardsRef.current?.([...current.cardIds]);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clearSelection, dispatch, openCardsInStage, phase.kind, store]);

  React.useEffect(() => {
    if (!exposeDebugApi) return;
    const api: CellCanvasDebugApi = {
      setViewAt: (wx, wy, zoom, sx, sy) => viewAt(wx, wy, zoom, sx, sy),
      getViewport: () => viewportRef.current,
      getStats: () => ({
        cards: graphRef.current.cards.length,
        pipes: graphRef.current.pipes.length,
        deepCount: layoutRef.current?.deepCount ?? 0,
        reroutes: rerouteRef.current,
        draggedCardId: draggedRef.current,
      }),
      getSelection: () => store.getSelection(),
      setSelection: (next) => commitSelection(next),
      lastConnectDropEmpty: lastDropEmptyRef.current,
      fit: () => fitGraph(),
    };
    window.__cellCanvas = api;
    return () => {
      if (window.__cellCanvas === api) delete window.__cellCanvas;
    };
  }, [commitSelection, exposeDebugApi, fitGraph, store, viewAt]);

  const firstSelectedPipeId = React.useMemo(() => {
    for (const id of selection.pipeIds) if (activePipeIds.has(id)) return id;
    return null;
  }, [selection.pipeIds, activePipeIds]);

  const wipedPipeId =
    hoveredPipeId && activePipeIds.has(hoveredPipeId)
      ? hoveredPipeId
      : firstSelectedPipeId;
  const wipedIntensity =
    wipedPipeId &&
    (selection.pipeIds.has(wipedPipeId) || inspectedPipeId === wipedPipeId)
      ? 1
      : wipedPipeId
        ? 0.5
        : 0;
  const hotPortKey = wiring?.target
    ? wellKey(
        wiring.target.cardId,
        wiring.target.port.direction,
        wiring.target.port.id,
      )
    : previewPortKey;

  const dropEmptyAttr = lastConnectDropEmpty
    ? `${lastConnectDropEmpty.sourceCardId}:${lastConnectDropEmpty.sourcePortId}@${lastConnectDropEmpty.targetCell.col},${lastConnectDropEmpty.targetCell.row}`
    : undefined;

  const mergeSuggestionsEnabled =
    editable && canMerge !== undefined && onMergeArtifactCardRun !== undefined;
  const mergeSuggestions = React.useMemo<readonly ArtifactMergeSuggestion[]>(
    () =>
      mergeSuggestionsEnabled && canMerge
        ? findArtifactMergeSuggestions(selectableCards, surfaceById, canMerge)
        : [],
    [canMerge, selectableCards, mergeSuggestionsEnabled, surfaceById],
  );
  const showMergeSuggestions =
    movingCardIds.size === 0 && resizePreview === null && wiring === null;

  const mergeTargetCard = mergeTarget
    ? index.cardsById.get(mergeTarget.cardId)
    : undefined;

  // Whether each sequence (or multi-page artifact) card has the free columns to spread in place.
  const spreadItemCount = (
    surface: CellCardSurfaceData | undefined,
  ): number => {
    if (surface?.kind !== "artifact") return 0;
    const count = surface.itemCount ?? 1;
    if (count > 1) return count;
    return surface.stackItems?.length ?? 1;
  };
  const spreadableById = React.useMemo(() => {
    const spreadable = new Map<string, boolean>();
    for (const card of foregroundCards) {
      const itemCount = spreadItemCount(surfaceById[card.id]);
      if (itemCount < 2) continue;
      spreadable.set(
        card.id,
        computeSequenceSpreadLayout({ card, itemCount, foregroundCards })
          .canExpand,
      );
    }
    return spreadable;
  }, [foregroundCards, surfaceById]);

  // The spread closes when its card goes, is left holding one item, or is
  // boxed in.
  const expandedCard = expandedSequenceId
    ? index.cardsById.get(expandedSequenceId)
    : undefined;
  const expandedSurface = expandedSequenceId
    ? surfaceById[expandedSequenceId]
    : undefined;
  const expandedItemCount = spreadItemCount(expandedSurface);
  const expandedLayout = React.useMemo(
    () =>
      expandedCard && expandedItemCount > 1
        ? computeSequenceSpreadLayout({
            card: expandedCard,
            itemCount: expandedItemCount,
            foregroundCards,
            viewportWorldWidth: spreadViewportWidth,
            preferredVisibleCount: spreadVisibleCount,
          })
        : null,
    [
      expandedCard,
      expandedItemCount,
      foregroundCards,
      spreadViewportWidth,
      spreadVisibleCount,
    ],
  );
  const openSequence: {
    card: CellCardModel;
    surface: ArtifactCardSurfaceData;
    layout: OpenSequenceSpreadLayout;
  } | null =
    expandedCard &&
    !mutedCardIds?.has(expandedCard.id) &&
    expandedSurface?.kind === "artifact" &&
    expandedLayout?.canExpand
      ? { card: expandedCard, surface: expandedSurface, layout: expandedLayout }
      : null;
  if (expandedSequenceId !== null && openSequence === null) {
    setExpandedSequenceId(null);
  }
  const spreadOpen =
    openSequence !== null && !movingCardIds.has(openSequence.card.id);
  const spreadInsertTarget =
    spreadOpen && drag?.spreadInsert?.spreadCardId === openSequence.card.id
      ? drag.spreadInsert
      : null;
  const openSequenceIsArtifactSequence =
    openSequence !== null && (openSequence.surface.itemCount ?? 1) > 1;

  React.useLayoutEffect(() => {
    openSpreadRef.current =
      spreadOpen && openSequence && openSequenceIsArtifactSequence
        ? {
            card: openSequence.card,
            layout: openSequence.layout,
            windowStart: spreadWindowStart,
            itemCount:
              openSequence.surface.stackItems?.length ??
              openSequence.surface.itemCount ??
              0,
          }
        : null;
  });

  const toggleSequence = React.useCallback(
    (cardId: string) => {
      const width = containerRef.current?.clientWidth ?? 0;
      setSpreadViewportWidth(
        width > 0 ? width / getViewport().zoom : undefined,
      );
      setSpreadVisibleCount(undefined);
      setSpreadWindowStart(0);
      setExpandedSequenceId((current) => (current === cardId ? null : cardId));
    },
    [getViewport],
  );
  const closeSequence = React.useCallback(() => {
    setExpandedSequenceId(null);
  }, []);
  const moveSpreadSequence = React.useCallback(
    (cardId: string, col: number, row: number) => {
      onMoveCardsRef.current?.([{ cardId, col, row }]);
    },
    [],
  );

  const portChooserCard = portChooserAt
    ? (graph.cards.find((card) => card.id === portChooserAt.cardId) ?? null)
    : null;
  const portChooser =
    portChooserCard && editable ? (
      <CellPortChooser
        key={`${portChooserCard.id}:${portChooserAt?.portKey ?? ""}`}
        card={portChooserCard}
        sources={portChooserSources(
          portChooserCard,
          graph.cards,
          surfaceById,
          canWire,
          index.connectedPortIdsByCardId,
          graph.pipes,
        )}
        onConnect={connectFromChooser}
        onAddNode={
          onConnectDropEmpty
            ? (port) => addNodeFromChooser(portChooserCard.id, port)
            : undefined
        }
        initialPortKey={portChooserAt?.portKey ?? null}
        onClose={() => setPortChooserAt(null)}
      />
    ) : null;

  const offsetOf = (card: CellCardModel) => {
    if (
      movingCardIds.has(card.id) &&
      dragFrame &&
      phase.kind === "draggingCards"
    ) {
      // The shell may already have applied the release while the spring
      // still draws offsets measured from the pickup cells.
      const initial = phase.session.initialCells.get(card.id);
      if (!initial || !phase.pointerReleased) return dragFrame.visualOffset;
      return {
        x: dragFrame.visualOffset.x + (initial.col - card.col) * CELL_SIZE,
        y: dragFrame.visualOffset.y + (initial.row - card.row) * CELL_SIZE,
      };
    }
    const remotePosition = remoteCardPositions.get(card.id);
    if (!remotePosition) return undefined;
    return {
      x: remotePosition.x - card.col * CELL_SIZE,
      y: remotePosition.y - card.row * CELL_SIZE,
    };
  };

  /** What releasing the drag here would do to who belongs to a Graph. */
  const dropChange = drag?.movedBeyondClick ? drag.membership : null;

  // Stretch the visible frame during a member drag or resize, without
  // changing the hit-test grid or relaying out pipes on every animation frame.
  const memberRect = (id: string) => {
    const member = index.cardsById.get(id);
    if (!member) return undefined;
    const offset = offsetOf(member);
    if (!offset) return member;
    return {
      ...member,
      col: member.col + offset.x / CELL_SIZE,
      row: member.row + offset.y / CELL_SIZE,
    };
  };

  const [wasPassive, setWasPassive] = React.useState(() =>
    nextPassiveInterior(false, viewport.zoom),
  );
  const passiveInterior = nextPassiveInterior(wasPassive, viewport.zoom);
  if (passiveInterior !== wasPassive) setWasPassive(passiveInterior);
  const fadeZoom = useFadeZoom({
    zoom: viewport.zoom,
    passive: passiveInterior,
    cardCount: foregroundCards.length,
  });

  const viewMeasured = viewSize.width > 0 && viewSize.height > 0;
  // Marquee previews can sweep over a single card; only committed selection
  // counts as a card the user picked to work with.
  const soleSelectedId =
    marquee === null && selection.cardIds.size === 1
      ? (selection.cardIds.values().next().value ?? null)
      : null;
  const operatorLodCards = React.useMemo(
    () =>
      foregroundCards
        .filter((card) => {
          const surface = surfaceById[card.id];
          return (
            surface?.kind === "operator" &&
            (surface.python || (surface.configFields?.length ?? 0) > 0)
          );
        })
        .map((card) => ({
          id: card.id,
          inViewport: cardNearViewport(card, viewport, viewSize, 0),
          nearViewport: cardNearViewport(card, viewport, viewSize),
          immediate:
            card.id === soleSelectedId || activeServicePort?.cardId === card.id,
        })),
    [
      foregroundCards,
      surfaceById,
      viewport,
      viewSize,
      soleSelectedId,
      activeServicePort?.cardId,
    ],
  );
  const operatorLodStore = useOperatorConfigLod({
    zoom: viewport.zoom,
    passive: passiveInterior,
    viewMeasured,
    cards: operatorLodCards,
    cameraKey: `${viewport.x},${viewport.y},${viewport.zoom}`,
  });

  /** A double-click on a card too small to read flies in to it. */
  const onDoubleClickCapture = (event: React.MouseEvent) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest(SPACE_OWNED_SELECTOR)) return;
    const element = event.target.closest<HTMLElement>(
      '[data-cell-card][data-passive="true"]',
    );
    const card = effectiveGraph.cards.find(
      ({ id }) => id === element?.dataset.cardId,
    );
    if (!card) return;
    // The card's own double-click (the Stage, a rename, a note's editor)
    // waits until it can be read.
    event.stopPropagation();
    viewAt(
      (card.col + card.widthCells / 2) * CELL_SIZE,
      (card.row + card.heightCells / 2) * CELL_SIZE,
      1,
      undefined,
      undefined,
      "glide",
    );
  };

  /** One card on the canvas. */
  const renderCard = (card: CellCardModel) => {
    const focused = false;
    const isMoving = !focused && movingCardIds.has(card.id);
    const visualOffset = offsetOf(card);
    const isSelected = selection.cardIds.has(card.id);
    const previewMode = cardPreviewMode(
      card,
      {
        focused,
        soleSelected: isSelected && selection.cardIds.size === 1,
        editing: inlineEditingCardId === card.id,
        linked: selectionLinks?.liveCardIds.has(card.id) ?? false,
      },
      viewport,
      viewSize,
    );
    const laidPortIds =
      index.connectedPortIdsByCardId.get(card.id) ?? EMPTY_PORT_IDS;
    // Punched, the port a pipe is being wired from already has its pipe in
    // the hole: the preview runs on from it under the card.
    const connectedPortIds =
      punched && wiring?.fromCardId === card.id
        ? new Set([
            ...laidPortIds,
            cellPortKey(wiring.fromPort.direction, wiring.fromPort.id),
          ])
        : laidPortIds;
    const openServicePortId =
      activeServicePort?.cardId === card.id
        ? activeServicePort.portId
        : undefined;
    const activePortKey = openServicePortId
      ? `${card.id}:${cellPortKey("input", openServicePortId)}`
      : hotPortKey?.startsWith(`${card.id}:`)
        ? hotPortKey
        : null;
    const surface = surfaceById[card.id];
    const resolvedCard = editable ? card : projectReadOnlyCard(card);

    if (card.originSource) {
      const { pipeId } = card.originSource;
      const muted = mutedCardIds?.has(card.id) ?? false;
      return (
        <div
          key={card.id}
          inert={muted}
          {...stylex.props(muted ? s.mutedSlot : s.cardSlot)}
        >
          <CellOriginSource
            card={card}
            visualOffset={visualOffset}
            material={look.material}
            corners={look.corners}
            well={look.well}
            pipe={look.pipe}
            cardFill={look.cardFill}
            connectedPortIds={connectedPortIds}
            selected={selection.pipeIds.has(pipeId)}
            passive={passiveInterior}
            anchor={portAnchorCenter(card, card.ports[0]!, punched)}
            onInspect={inspectOrigin}
          />
        </div>
      );
    }
    if (!surface) return null;

    const canvasHandlers = focused
      ? {}
      : {
          onCardPointerDown,
          onPortPointerDown: editable ? onPortPointerDown : undefined,
          onResizeStart: editable ? onResizeStart : undefined,
          onResizeMove: editable ? onResizeMove : undefined,
          onResizeEnd: editable ? onResizeEnd : undefined,
          onRemove: editable ? onRemoveSingleCard : undefined,
          onConnectPorts: editable && onConnect ? openPortChooser : undefined,
          onFocusCard: onOpenInStage ? openCardInStage : undefined,
          onTitleClick:
            editable && surface.kind === "operator" ? onSwapCard : undefined,
          titleHidden: card.id === swappingCardId,
        };
    const baseProps = {
      card: resolvedCard,
      // A card being typed in stays awake at any zoom.
      passive: passiveInterior && inlineEditingCardId !== card.id,
      visualOffset: focused ? undefined : visualOffset,
      material: look.material,
      corners: look.corners,
      well: look.well,
      pipe: look.pipe,
      // The focused copy is read, not seen through: its plate is solid
      // whatever fill the canvas glass uses.
      cardFill: focused ? undefined : look.cardFill,
      // The focused copy is the one being worked with, so it is held: a
      // table, a viewer or a map only takes the pointer on a held card.
      selected: focused || isSelected,
      dragging: isMoving,
      // A connected port's ring is the glass stage's, which the focus view
      // does not draw: there every recessed or flat port draws its own, and
      // a punched socket paints its bore (floor and stub) since no stage
      // lies beneath the focused copy.
      connectedPortIds:
        focused && look.well !== "punched" ? EMPTY_PORT_IDS : connectedPortIds,
      activePortKey: focused ? null : activePortKey,
      focused,
      ...canvasHandlers,
    };

    // One card's render failure draws a fallback card in its place; the other
    // cards, the pipes and the canvas keep working.
    const muted = mutedCardIds?.has(card.id) ?? false;
    const guard = (content: React.ReactNode, resetKey?: string) => (
      <div
        key={card.id}
        inert={muted}
        data-graph-muted={muted || undefined}
        data-operator-culled={
          (surface.kind === "operator" &&
            previewMode === "offscreen" &&
            viewSize.width > 0 &&
            viewSize.height > 0 &&
            !isSelected &&
            !isMoving &&
            !visualOffset &&
            !activePortKey &&
            card.id !== swappingCardId) ||
          undefined
        }
        {...stylex.props(muted ? s.mutedSlot : s.cardSlot)}
      >
        <CellCardBoundary
          base={baseProps}
          kind={surface.kind}
          resetKeys={[resetKey]}
        >
          {content}
        </CellCardBoundary>
      </div>
    );

    switch (surface.kind) {
      case "operator":
        return guard(
          <CellOperatorCard
            key={card.id}
            {...baseProps}
            surface={surface}
            {...(surface.areaPreview ? { previewMode } : {})}
            configMode={focused ? "full" : undefined}
            configLodStore={operatorLodStore}
            onRun={onOperatorRun}
            onAddPlug={editable ? onOperatorAddPlug : undefined}
            onRemovePlug={editable ? onOperatorRemovePlug : undefined}
            onReorderPlug={editable ? onOperatorReorderPlug : undefined}
            onConfigChange={editable ? onOperatorConfigChange : undefined}
            onToggleConfigSection={onOperatorToggleConfigSection}
            onToggleAppendix={onOperatorToggleAppendix}
            onOutputPortClick={onOutputPortClick}
            onPlaceOutputPort={
              editable && !focused ? onPlaceOutputPort : undefined
            }
            openServicePortId={focused ? undefined : openServicePortId}
            onPickServiceEngine={
              editable && !focused ? onPickServiceEngine : undefined
            }
            onListFieldOptions={
              editable ? onOperatorListFieldOptions : undefined
            }
            onPromoteConfigField={
              editable ? onOperatorPromoteConfigField : undefined
            }
            onUnbindConfigField={
              editable ? onOperatorUnbindConfigField : undefined
            }
          />,
        );
      case "artifact":
        // While it slides under the stack it joined, its tuck stands in.
        if (!focused && tuckingCardIds.has(card.id)) return null;
        return guard(
          <CellArtifactCard
            key={card.id}
            {...baseProps}
            surface={surface}
            previewMode={previewMode}
            previewInView={
              previewMode !== "offscreen" &&
              cardNearViewport(card, viewport, viewSize, 0)
            }
            previewEdge={cardPictureEdge(
              card,
              viewport.zoom,
              window.devicePixelRatio || 1,
            )}
            stackStyle={look.stackStyle}
            mergeHover={!focused && mergeTarget?.cardId === card.id}
            merging={
              !focused && mergeTarget !== null && draggedCardId === card.id
            }
            onInspect={
              onArtifactInspect ?? (onOpenInStage ? inspectArtifact : undefined)
            }
            onRequestOpenInStage={onOpenInStage ? inspectArtifact : undefined}
            onDownload={onArtifactDownload}
            onSaveToLibrary={onArtifactSaveToLibrary}
            onEdit={editable ? onArtifactEdit : undefined}
            onConvertToSchemaBuilder={
              editable ? onConvertToSchemaBuilder : undefined
            }
            onDuplicateAndEdit={
              editable ? onArtifactDuplicateAndEdit : undefined
            }
            onRename={editable ? onArtifactRename : undefined}
            // A sequence spreads on the canvas, behind the focus view.
            onExpandSequence={focused ? undefined : toggleSequence}
            onUngroup={editable ? onUngroupArtifactCard : undefined}
            onImageLoad={onArtifactImageLoad}
            inlineEditingCardId={
              editable && inlineEditingCardId === card.id ? card.id : null
            }
            onSetInlineEditingCardId={
              editable ? onSetInlineEditingCardId : undefined
            }
            onInlineArtifactSaved={editable ? onInlineArtifactSaved : undefined}
            sequenceExpanded={!focused && openSequence?.card.id === card.id}
            canExpandSequence={spreadableById.get(card.id) ?? true}
          />,
          surface.artifact?.artifact_id,
        );
      case "collection":
        return guard(
          <CellCollectionCard
            key={card.id}
            {...baseProps}
            surface={surface}
            onRemoveMember={editable ? onCollectionRemoveMember : undefined}
            onReorderPlug={editable ? onOperatorReorderPlug : undefined}
          />,
        );
      case "graph": {
        const members = membersAfterChange(
          surface.memberIds,
          card.id,
          dropChange,
        );
        const followsMembers =
          !visualOffset &&
          (dragFrame || resizePreview || remoteCardPositions.size > 0) &&
          !isFolded(card.id, surfaceById, namedGraphs);
        return guard(
          <CellNamedGraph
            key={card.id}
            {...baseProps}
            card={
              followsMembers
                ? frameAroundMembers(resolvedCard, members, memberRect)
                : resolvedCard
            }
            surface={surface}
            graph={namedGraphs?.get(surface.graphId)}
            editable={editable}
            dropTarget={dropChange?.graphId === surface.graphId}
            inlineEditingCardId={
              editable && inlineEditingCardId === card.id ? card.id : null
            }
            onSetInlineEditingCardId={
              editable ? onSetInlineEditingCardId : undefined
            }
          />,
        );
      }
      case "annotation":
        return guard(
          <CellAnnotationCard
            key={card.id}
            {...baseProps}
            surface={surface}
            onColorChange={editable ? onAnnotationColorChange : undefined}
            onTextChange={editable ? onAnnotationTextChange : undefined}
            inlineEditingCardId={
              editable && inlineEditingCardId === card.id ? card.id : null
            }
            onSetInlineEditingCardId={
              editable ? onSetInlineEditingCardId : undefined
            }
          />,
        );
    }
  };

  return (
    <CellCanvasProvider store={store}>
      <div
        ref={containerRef}
        data-cell-canvas="true"
        data-graph={dataGraph}
        data-editable={editable ? "true" : "false"}
        data-connect-drop-empty={dropEmptyAttr}
        data-cell-pan-cover={panCover ? "true" : undefined}
        {...stylex.props(s.root)}
        onPointerDownCapture={onRootPointerDownCapture}
        onPointerDown={onRootPointerDown}
        onDoubleClickCapture={onDoubleClickCapture}
      >
        <CellGlassStage
          viewport={viewport}
          viewSize={viewSize}
          look={look}
          restingPipes={restingPipes}
          channels={channels}
          onChannelSelect={(pipeIds, point) =>
            setChannelMenu({ pipeIds, point })
          }
          restingWells={resting.wells}
          movingPipes={movingPipes}
          movingWells={dragFrame?.movingWells ?? EMPTY_WELLS}
          highlightedPipeIds={highlightedPipeIds}
          mutedPipeIds={mutedPipeIds}
          wipedPipeId={wipedPipeId}
          wipedIntensity={wipedIntensity}
          cellSize={CELL_SIZE}
          dragging={movingCardIds.size > 0 || wiring !== null}
          onPipeHover={onPipeHover}
          onPipeSelect={onPipeSelect}
        />
        {backdropCards.length > 0 ? (
          <CellViewportLayer
            layer="under-cards"
            viewport={viewport}
            fadeZoom={fadeZoom}
          >
            {backdropCards.map((card) => renderCard(card))}
          </CellViewportLayer>
        ) : null}
        {/* After the frames, before the cards: a pipe being wired lies over
            the frost and any frame, and slides under every card it crosses. */}
        <CellConnectionPreview
          viewport={viewport}
          look={look}
          preview={connectionPreview}
        />
        <div
          data-cell-viewport="true"
          {...stylex.props(s.world)}
          style={{
            transform: `translate3d(${viewport.x}px, ${viewport.y}px, 0) scale(${viewport.zoom})`,
            ...zoomOpticsStyle(fadeZoom),
          }}
        >
          <CellLandingOutlines
            outlines={[
              // Over a merge or spread drop target the card joins that
              // sequence, so no grid landing is shown.
              ...(dragFrame?.showGhostCells &&
              mergeTarget === null &&
              spreadInsertTarget === null
                ? dragFrame.ghostBoxes.map((ghost) => ({
                    cardId: ghost.cardId,
                    bounds: ghost,
                  }))
                : []),
              ...(dropGhost
                ? [{ cardId: WIRE_DROP_GHOST_ID, bounds: dropGhost.landing }]
                : []),
            ]}
          />
          <CellSelectionLinkLayer
            cards={graph.cards}
            lines={selectionLinks?.lines ?? NO_SELECTION_LINK_LINES}
          />
          <div {...stylex.props(s.cards)}>
            <CellStackTuckLayer
              tucks={stackTucks}
              onSettled={onStackTuckSettled}
            />
            {foregroundCards.map((card) =>
              spreadOpen && openSequence?.card.id === card.id
                ? null
                : renderCard(card),
            )}
          </div>
        </div>
        <CellViewportLayer
          layer="over-cards"
          viewport={viewport}
          fadeZoom={fadeZoom}
        >
          <CellDockedBridgeLayer
            joins={visibleDockedJoins}
            punched={punched}
            selectedPipeIds={selection.pipeIds}
            hoveredPipeId={hoveredPipeId}
            onJoinHover={onPipeHover}
            onJoinSelect={(pipeId) => {
              onPipeSelect(pipeId);
              const join = visibleDockedJoins.find(
                (candidate) => candidate.pipeId === pipeId,
              );
              onSelectEdgeAttachmentRef.current?.(pipeId, join?.seamPoint);
            }}
          />
          {visiblePipeAttachments.map((attachment) => (
            <CellEdgeSelectorPill
              key={attachment.pipeId}
              attachment={attachment}
              selected={selection.pipeIds.has(attachment.pipeId)}
              hovered={hoveredPipeId === attachment.pipeId}
              onHover={onPipeHover}
              onSelect={(pipeId) => {
                onPipeSelect(pipeId);
                onSelectEdgeAttachmentRef.current?.(pipeId, attachment.anchor);
              }}
              onRemove={editable ? onRemovePipeAttachment : undefined}
            >
              {onSelectEdgeAttachment ? (
                <IconButton
                  size="2xs"
                  variant="ghost"
                  shape="round"
                  label="Edit connection"
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    onPipeSelect(attachment.pipeId);
                    onSelectEdgeAttachmentRef.current?.(
                      attachment.pipeId,
                      attachment.anchor,
                    );
                  }}
                >
                  <ChevronDown size={11} />
                </IconButton>
              ) : null}
            </CellEdgeSelectorPill>
          ))}
          {showMergeSuggestions && onMergeArtifactCardRun
            ? mergeSuggestions.map((suggestion) => (
                <CellArtifactMergeSuggestionOverlay
                  key={suggestion.id}
                  suggestion={suggestion}
                  onMerge={mergeArtifactRun}
                />
              ))
            : null}
          {mergeTarget && mergeTargetCard ? (
            <CellArtifactMergeTargetOverlay
              card={mergeTargetCard}
              itemCount={mergeTarget.itemCount}
            />
          ) : null}
          {spreadOpen && openSequence ? (
            <ErrorBoundary
              key={openSequence.card.id}
              boundary="sequence spread"
              fallback={() => renderCard(openSequence.card)}
            >
              <React.Suspense fallback={renderCard(openSequence.card)}>
                <CellArtifactSequenceSpread
                  card={openSequence.card}
                  surface={openSequence.surface}
                  layout={openSequence.layout}
                  foregroundCards={foregroundCards}
                  screenToWorld={screenToWorld}
                  material={look.material}
                  corners={look.corners}
                  stackStyle={look.stackStyle}
                  cardFill={look.cardFill}
                  well={look.well}
                  externalInsertSlot={spreadInsertTarget?.slot ?? null}
                  onWindowStartChange={setSpreadWindowStart}
                  onClose={closeSequence}
                  onPreferredVisibleCountChange={setSpreadVisibleCount}
                  onMove={
                    editable && onMoveCards ? moveSpreadSequence : undefined
                  }
                  onInspect={
                    onArtifactInspect ??
                    (onOpenInStage ? inspectArtifact : undefined)
                  }
                  onReorder={
                    editable &&
                    openSequenceIsArtifactSequence &&
                    !openSequence.surface.producerLinked
                      ? onReorderArtifactCardItem
                      : undefined
                  }
                  onExtract={
                    editable && openSequenceIsArtifactSequence
                      ? onExtractArtifactCardItem
                      : undefined
                  }
                  onRemoveItem={
                    editable &&
                    openSequenceIsArtifactSequence &&
                    !openSequence.surface.producerLinked
                      ? onRemoveArtifactCardItem
                      : undefined
                  }
                  onGestureActiveChange={handleSpreadGestureActiveChange}
                />
              </React.Suspense>
            </ErrorBoundary>
          ) : null}
          <CellRemotePresenceLayer
            peers={remotePeers}
            cards={foregroundCards}
            zoom={viewport.zoom}
          />
          <CellMarqueeOverlay marquee={marquee} />
        </CellViewportLayer>
        {panCover ? (
          <div
            aria-hidden="true"
            {...stylex.props(s.panCover, mousePanning && s.panCoverGrabbing)}
          />
        ) : null}
        {dropSlot && (
          <CellViewportLayer layer="over-cards" viewport={viewport}>
            <DiscoverySkeleton
              rect={dropSlot}
              offset={dropOffset ?? undefined}
              direction={wireDirection}
              look={look}
              port={{
                color: connectionPreview?.color ?? tokens.colorAccent,
                sequence: connectionPreview?.sequence ?? false,
                connected: connectionPreview !== null,
              }}
            />
          </CellViewportLayer>
        )}
        {/* The viewport's context changes every frame the camera moves, and
            React then searches everything under its provider for readers. Keep
            the cards out from under it. */}
        <CellCanvasProvider viewportApi={viewportApi} store={store}>
          {children}
        </CellCanvasProvider>
      </div>
      {/* Outside the root: a press on its portalled backdrop must not pan. */}
      {portChooser}
      {channelMenu && (
        <PipeChannelMenu
          point={channelMenu.point}
          pipeIds={channelMenu.pipeIds}
          graph={effectiveGraph}
          mutedPipeIds={mutedPipeIds}
          onPreview={onPipeHover}
          onPick={onPipeSelect}
          onClose={() => setChannelMenu(null)}
        />
      )}
    </CellCanvasProvider>
  );
}
