import type { PythonEditorSource } from "../authoring/python-editor/PythonEditor";
import type { TiffWindow } from "../artifacts/tiff-window";
import type { BuilderEditorProps } from "../config-ui/schema-builder-editor";
import type { ArtifactPreviewKind, ArtifactRef } from "@/lib/api";

import type {
  CreateCredential,
  Credential,
  CredentialVerification,
  NodeSecretStatus,
} from "@/lib/api";
import type { NodeFieldOptions } from "@/lib/api/contract";
import type { CredentialProvider } from "@/features/credentials/CredentialForm";
import type { NodeCredentialSelection } from "../authoring/node-secrets";
import type {
  ConnectedInputPortMap,
  SchemaField,
} from "../config-ui/config-schema";
import type {
  PortTableSource,
  TableColumnFetchScope,
} from "../config-ui/table-columns";
import type { WorkflowNodeSecretState } from "../authoring/node-secrets";
import type { ResultOrigin } from "../artifacts/recognition-history";

import type { StageViewport } from "./cell-glass-stage";
import type { CallabilityIssueKind } from "../authoring/graph-interface";
import type {
  CellCoord,
  CellPort,
  CellRect,
  PortShape,
  WorldPoint,
} from "./cell-model";
import type { WorldBounds } from "./use-cell-viewport";

export type { ArtifactPreviewKind };

/**
 * Frozen cross-lane contracts for the cell-canvas engine.
 * Pure types only so engine core, real cards/overlays, and workbench adapters
 * can be built and tested in parallel with guaranteed compile-time alignment.
 */

export interface CellDockedJoin {
  pipeId: string;
  sourceCardId: string;
  sourcePortId: string;
  targetCardId: string;
  targetPortId: string;
  /** Vertical grid line shared by sourceCard right edge and targetCard left edge. */
  seamCol: number;
  /** World row shared by both ports. */
  row: number;
  /** World centre of the docked seam: `{ x: seamCol * CELL_SIZE, y: (row + 0.5) * CELL_SIZE }`. */
  seamPoint: WorldPoint;
  color: string;
  /**
   * Either end is a list. The strands follow {@link sourceSequence} and
   * {@link targetSequence}; this stays the join-level flag callers already read.
   */
  sequence: boolean;
  /** The source output is a list (`shape: "many"`). */
  sourceSequence: boolean;
  /** The target input is a list (`shape: "many"`). */
  targetSequence: boolean;
  enabled: boolean;
  projectionLabel?: string | null;
  conversionLabel?: string | null;
}

export interface CellPipeAttachment {
  pipeId: string;
  /** World centre of the 3x1-cell EdgeSelector pill above the glass. */
  anchor: WorldPoint;
  segmentOrientation: "horizontal" | "vertical";
  widthCells: number;
  heightCells: number;
  label: string;
  conversionLabel?: string | null;
  color: string;
  enabled: boolean;
  isDocked: boolean;
  /** The remove control's label and tooltip; the pill falls back to "Remove connection". */
  removeLabel?: string;
}

export interface CellSelectionSnapshot {
  cardIds: ReadonlySet<string>;
  pipeIds: ReadonlySet<string>;
}

export interface CellMarqueeRect {
  start: WorldPoint;
  current: WorldPoint;
}

export interface CellRemotePeerState {
  actorId: string;
  sessionId?: string;
  displayName: string;
  color: string;
  cursor: WorldPoint | null;
  activity?: "idle" | "moving_nodes" | "editing_node" | "connecting";
  selectedCardIds: readonly string[];
  /** What the peer is acting on, else its selection: the cards framed for it. */
  focusedCardIds?: readonly string[];
  /** A token client rather than a person's browser. */
  agent?: boolean;
  /** Live snapped cell positions for cards currently dragged by this peer. */
  draggingCards: Readonly<Record<string, CellCoord>>;
}

export interface CellRemotePeerBadge {
  actorId: string;
  displayName: string;
  color: string;
}

export interface CellCardInteractionState {
  selected: boolean;
  hovered: boolean;
  dragging: boolean;
  resizing: boolean;
  /** Referentially stable when unchanged (empty frozen array when none). */
  remoteSelectedBy: readonly CellRemotePeerBadge[];
  remoteDragCell: CellCoord | null;
  remoteDragColor: string | null;
}

export interface CellPipeInteractionState {
  selected: boolean;
  hovered: boolean;
}

/**
 * Per-card / per-pipe external store compatible with `React.useSyncExternalStore`.
 * Changing selection, hover, or remote peer state notifies only affected ids.
 */
export interface CellInteractionStore {
  subscribeCard(cardId: string, listener: () => void): () => void;
  getCardState(cardId: string): CellCardInteractionState;

  subscribePipe(pipeId: string, listener: () => void): () => void;
  getPipeState(pipeId: string): CellPipeInteractionState;

  subscribeSelection(listener: () => void): () => void;
  /** Commands read the committed selection, even during a marquee. */
  getSelection(): CellSelectionSnapshot;
  getDisplayedSelection(): CellSelectionSnapshot;
  previewSelection(
    selection: { cardIds: Iterable<string>; pipeIds: Iterable<string> } | null,
  ): void;

  subscribeMarquee(listener: () => void): () => void;
  getMarquee(): CellMarqueeRect | null;

  subscribeRemotePeers(listener: () => void): () => void;
  getRemotePeers(): readonly CellRemotePeerState[];

  subscribeActivePort(listener: () => void): () => void;
  getActivePortKey(): string | null;

  setSelection(next: {
    cardIds?: Iterable<string>;
    pipeIds?: Iterable<string>;
  }): void;
  toggleCardSelection(cardId: string): void;
  clearSelection(): void;
  setHoveredCard(cardId: string | null): void;
  setHoveredPipe(pipeId: string | null): void;
  setDraggingCards(cardIds: Iterable<string>): void;
  setResizingCard(cardId: string | null): void;
  setMarquee(rect: CellMarqueeRect | null): void;
  setRemotePeers(peers: readonly CellRemotePeerState[]): void;
  setActivePortKey(key: string | null): void;
}

export interface CellViewportApi {
  viewport: StageViewport;
  screenToWorld(clientX: number, clientY: number): WorldPoint;
  worldToScreen(world: WorldPoint): WorldPoint;
  zoomAtCenter(nextZoom: number): void;
  zoomBy(factor: number): void;
  fitRect(bounds: WorldBounds, paddingRatio?: number, maxZoom?: number): void;
  viewAt(
    worldX: number,
    worldY: number,
    zoom: number,
    screenX?: number,
    screenY?: number,
  ): StageViewport;
}

export type CellResizeEdge = "e" | "s" | "se";

export interface CellResizeCommit {
  cardId: string;
  widthCells: number;
  heightCells: number;
}

export interface CellConnectDropEmptyEvent {
  sourceCardId: string;
  sourcePortId: string;
  slot: CellRect;
  /**
   * Where the drop card was drawn at the release, if a wire was dragged: it
   * glides from there into `slot`.
   */
  ghostOrigin?: WorldPoint;
  direction: "downstream" | "upstream";
  worldPoint: WorldPoint;
  targetCell: CellCoord;
  clientPoint: WorldPoint;
  /**
   * `chooser`: the person asked the port chooser for a new node, so nothing
   * was dropped and `clientPoint` is a suggestion beside the card, not a spot
   * the finger left on empty canvas.
   */
  trigger?: "drop" | "chooser";
}

// --- Real Grafy Card Surface Data (zero DOM measurement contracts) ---------

export type CellConfigFieldKind =
  | "text"
  | "select"
  | "toggle"
  | "number"
  | "multiline"
  /** A field drawn from its config schema: `schemaField` says which control. */
  | "schema"
  /** A named group's header row: `section` says whether it is open. */
  | "group"
  /** The row that folds a card's untouched advanced fields away. */
  | "advanced"
  /** One quiet row naming config issues no shown field can display. */
  | "issues";

export interface CellConfigSectionRow {
  /** The key `onToggleConfigSection` receives, e.g. `group:Style`. */
  key: string;
  open: boolean;
  /** Fields behind the row. */
  count: number;
  /** Validation issues in those fields. */
  issueCount: number;
}

export interface CellConfigFieldSpec {
  id: string;
  label: string;
  kind: CellConfigFieldKind;
  /**
   * The value a simple control shows. A `schema` field carries the stored
   * value in `rawValue` too, whatever its shape; this stays its primitive face.
   */
  value: string | number | boolean;
  options?: readonly { value: string; label: string }[];
  placeholder?: string;
  /** Width span in half-card shelf units: 1 = half shelf, 2 = full shelf (default 2). */
  span?: 1 | 2;
  /** Dense 25px rows occupied (default 1 for single-line, 3 for multiline). */
  denseRows?: number;
  /** Quiet line under the control. */
  description?: string;
  /** The schema field a `schema` entry draws, with everything it declares. */
  schemaField?: SchemaField;
  /** The stored value of a `schema` field: an object, a list, or a primitive. */
  rawValue?: unknown;
  /** What validation says is wrong with this field, if anything. */
  issue?: string;
  /** A `group` or `advanced` row's disclosure. */
  section?: CellConfigSectionRow;
  /**
   * Set on an inline setting an edge or a Library origin may fill
   * (`config.<field>`). Its label row offers to promote it to a port, and the
   * row takes a Library drop. A wired or promoted setting is a port-band row
   * instead, and has no entry here.
   */
  binding?: CellConfigBinding;
}

/** An inline setting that may take a value from upstream instead. */
export interface CellConfigBinding {
  /** The input port that feeds it, `config.<field>`. */
  portId: string;
  /** The type the port takes, an `artifactTypeKey` id without its version. */
  artifactTypeId: string;
}

/** A credential slot declared by a node, with its status. */
export interface CellSecretInputSpec {
  name: string;
  title: string;
  description?: string;
  state: WorkflowNodeSecretState;
  message?: string;
  /**
   * Whether a key may be written now: the node is saved and the settings the
   * key is bound to still match the saved ones.
   */
  ready: boolean;
  /**
   * Changes when the key's binding does (graph, room epoch, or a config field
   * it depends on), so an editor holding a half-typed key starts over.
   */
  revision: string;
  vault?: {
    workspaceId: string;
    /** `manage_secrets`: add, rotate and re-verify the Workspace's keys. */
    canManageShared: boolean;
    /** `edit_project`: choose which key the node runs with. */
    canEditShared: boolean;
    /** `start_run`: ask the provider whether the node's key works. */
    canVerify: boolean;
    /** Where the Workspace's keys are managed: its settings page. */
    settingsHref?: string;
    credentials: readonly Credential[];
    status: NodeSecretStatus;
    provider: CredentialProvider;
    select: (selection: NodeCredentialSelection) => Promise<void>;
    verify: () => Promise<CredentialVerification>;
    refresh: () => Promise<void>;
    /**
     * Adds a key to the Workspace. Absent, the picker calls the API itself;
     * the sandbox passes its own so a new key lands in its fixture list.
     */
    create?: (body: CreateCredential) => Promise<Credential>;
  };
}

/**
 * The choices one card's config fields can offer, listed against what that card
 * currently holds.
 *
 * `scope` stands for the card's secret slots: bind a different key and it
 * changes, and every listing cached under the old one is dropped.
 */
export interface CellFieldOptionsSource {
  scope: string;
  refreshOnOpen?: boolean;
  list: (fieldName: string, includeAll: boolean) => Promise<NodeFieldOptions>;
}

/** Lists one card's field choices, for the card that holds them. */
export type CellFieldOptionsLister = (
  cardId: string,
  fieldName: string,
  includeAll: boolean,
) => Promise<NodeFieldOptions>;

export interface CellInstancePlugItem {
  plugId: string;
  label: string;
  connected: boolean;
  connectionMeta?: string | null;
  connectionMetaTitle?: string;
}

export interface CellInstancePlugGroup {
  portName: string;
  title: string;
  artifactTypeId: string;
  shape: PortShape;
  /** First cell rowOffset where this group's plugs begin. */
  startRowOffset: number;
  plugs: readonly CellInstancePlugItem[];
  orderHint?: string;
  /** False when the step's settings own the plugs: none is added or removed by hand. */
  canAdd?: boolean;
}

export interface CellExecutionAppendixOutput {
  port: string;
  label: string;
  count: number;
  kind: "single" | "sequence";
  typeLabel: string | null;
  typeKey?: string | null;
  toneColor?: string | null;
  artifactIds: readonly string[];
  /** Immutable run references. Only the leading items need small pictures. */
  preview?: {
    workspaceId: string;
    refs: readonly ArtifactRef[];
    kind: ArtifactPreviewKind | null;
    thumbnails: readonly string[];
    columnPair?: readonly [string, string];
  };
}

export interface CellExecutionAppendixSpec {
  title: string;
  kindBadge: string;
  /** Expanded rows, including the header. A collapsed tray always uses two. */
  heightCells: number;
  collapsed?: boolean;
  summaryText: string;
  previewLines?: readonly string[];
  itemCount?: number;
  kind?: "output" | "error";
  outputs?: readonly CellExecutionAppendixOutput[];
  errorText?: string | null;
  completedAtLabel?: string | null;
}

/** One streamed `node.progress` frame. */
export interface CellNodeProgressFrame {
  sequence: number;
  message: string;
  current: number | null;
  total: number | null;
}

/**
 * The newest progress frames for a node that is running or queued.
 * `recentMessages` is newest first.
 */
export interface CellNodeLiveProgress {
  latestMessage: string;
  current: number | null;
  total: number | null;
  recentMessages: readonly CellNodeProgressFrame[];
}

/** Empty required service input: pick a provider, or say none is enabled. */
export interface ServicePortPrompt {
  mode: "pick" | "empty";
  label: string;
  title?: string;
  settingsHref?: string;
}

export type AreaStepInput =
  | { readonly kind: "none" }
  | {
      readonly kind: "not-run";
      readonly producerId: string;
      readonly producerTitle: string;
    }
  | { readonly kind: "several" }
  | {
      readonly kind: "scan";
      readonly ref: ArtifactRef;
      /** Set while the producer has no current result: show the last picture, dimmed. */
      readonly outOfDate?: {
        readonly producerId: string;
        readonly producerTitle: string;
      };
    };

export interface AreaStepSurface {
  readonly scanTitle?: string;
  readonly workspaceId: string;
  readonly bandCells: number;
  readonly input: AreaStepInput;
  /** The configured rectangle, or null when the scope is the whole page. */
  readonly window: TiffWindow | null;
  readonly page: number;
  /** Titles of fields fed by a connection, e.g. ["Left", "Top"]. */
  readonly boundFields: readonly string[];
}
export interface OperatorCardSurfaceData {
  areaPreview?: AreaStepSurface;
  kind: "operator";
  /** A service provider belongs to a graph but has no independent run target. */
  isEngine?: boolean;
  statusLabel?: string;
  runDisabled?: boolean;
  /** Why the header run control is unavailable, when the graph itself cannot run. */
  runDisabledReason?: string;
  /**
   * Streamed events while this node is running or queued. Omitted once the
   * node leaves that state, so a finished card does not keep the last frame.
   */
  progress?: CellNodeLiveProgress | null;
  /** The run that owns this node is cancelling. */
  cancelling?: boolean;
  /** This node's run can be cancelled from the header. */
  canCancel?: boolean;
  /** Cancels the run that owns this node. */
  onCancelRun?: () => void;
  python?: PythonEditorSource;
  configFields?: readonly CellConfigFieldSpec[];
  /** Operator id for card-level config helpers (e.g. decision column auto-fill). */
  operatorId?: string;
  /** Upstream table sources keyed by input port name for `x-grafy-column-from-port` pickers. */
  tableColumnSources?: Readonly<Record<string, PortTableSource>>;
  /** Workspace/graph scope used to fetch upstream table column schemas. */
  tableColumnScope?: TableColumnFetchScope | null;
  schemaBuilder?: BuilderEditorProps;
  /** Applies a multi-field column patch (e.g. 1-click Auto-fill on `table.apply_decisions`). */
  onAutoFillColumns?: (patch: Record<string, string>) => void;
  /**
   * Open or closed, by section key, wherever the person chose: a group, the
   * advanced fields, or an object field nested at any depth. A section not
   * listed keeps its default.
   */
  configSections?: Readonly<Record<string, boolean>>;
  /** What each input port receives, for fields nested under a `visibleWhen`. */
  connectedInputPorts?: ConnectedInputPortMap;
  /** Write-only keys, behind the header's key button rather than in the band. */
  secretInputs?: readonly CellSecretInputSpec[];
  /** Unconnected required service inputs, keyed by port name. */
  servicePortPrompts?: Readonly<Record<string, ServicePortPrompt>>;
  instancePlugGroups?: readonly CellInstancePlugGroup[];
  appendix?: CellExecutionAppendixSpec | null;
}

/** One artifact of a sequence card, as its spread shows it. */
export interface ArtifactStackItem {
  artifactId: string;
  /** The item's artifact ref so spread slots can render its artifact view. */
  artifact?: ArtifactRef;
  /** The stored picture, for the focus view that zooms into it. */
  imageUrl?: string | null;
  /** A smaller picture for a spread slot; falls back to `imageUrl`. */
  thumbnailUrl?: string | null;
  label: string;
  byteSizeLabel?: string;
}

export interface InlineArtifactEditingProps {
  inlineEditingCardId?: string | null;
  onSetInlineEditingCardId?: (cardId: string | null) => void;
  onInlineArtifactSaved?: (cardId: string, nextRef: ArtifactRef) => void;
}

export interface NumericRange {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly label: string;
  readonly source: "config-port" | "local";
}

export interface ArtifactCardSurfaceData {
  numericRange?: NumericRange;
  kind: "artifact";
  previewKind: ArtifactPreviewKind;
  artifactTypeId: string;
  typeLabel: string;
  /** User-chosen card title when set; `card.title` displays this over `typeLabel`. */
  customTitle?: string;
  filename?: string;
  dimensionsLabel?: string;
  imageUrl?: string | null;
  /**
   * The next items' pictures in a sequence, after `imageUrl`: at most two,
   * shown as the card backs fanned behind the plate.
   */
  stackImageUrls?: readonly string[];
  /** How many artifacts the card holds, when it holds a sequence. */
  itemCount?: number;
  /**
   * Every item of a sequence, or every page of a single multi-page artifact
   * (such as a PDF document), in order, for its spread: its picture when the
   * browser can paint it, and its name.
   */
  stackItems?: readonly ArtifactStackItem[];
  /** Readable error and optional retry when a preview fails to load (e.g. PDF info). */
  previewError?: {
    readonly message: string;
    readonly onRetry?: () => void;
  };
  previewText?: string | null;
  tableHeaders?: readonly string[];
  tableRows?: readonly (readonly string[])[];
  byteSizeLabel?: string;
  /**
   * Live renderers read the artifact through the workspace. Sandbox and mock
   * graphs omit both and keep the static picture, table, or text above.
   */
  workspaceId?: string;
  artifact?: ArtifactRef;
  /** Format-aware download choices for a single artifact. */
  downloadFormats?: readonly {
    readonly format: string;
    readonly label: string;
  }[];
  /** Whether this single artifact is present in the Workspace Library. */
  inLibrary?: boolean;
  /** Catalog `authorable` for this card's type, when the registry lists it. */
  authorable?: boolean;
  /** The card follows a producer output rather than holding its own ref. */
  producerLinked?: boolean;
  /**
   * The producer this card follows is running or queued: the artifact the
   * plate shows is about to be replaced, so it shines until the new one lands.
   */
  producerWorking?: boolean;
  outOfDate?: boolean;
  /** TIFF text overlay. */
  tiffText?: {
    origin?: ResultOrigin;
    /**
     * While a recognition card has no result: the regions its producer reads,
     * shown in its place.
     */
    inputRegionsUrl?: string;
    url: string | null;
    recognized: boolean;
    /**
     * Why a card with no result is waiting: its producer is queued or
     * running, or its last run failed. Absent when it has not run.
     */
    producerState?: "working" | "failed";
  };
}

export interface CollectionCardMemberSpec {
  id: string;
  /** Zero-based position on the items port, including unconnected plugs. */
  portIndex: number;
  label: string;
  artifactTypeId: string;
  typeLabel: string;
  meta?: string;
}

export interface CollectionCardSurfaceData {
  kind: "collection";
  artifactTypeId: string;
  typeLabel: string;
  members: readonly CollectionCardMemberSpec[];
  /** When true, allocates 1 spare plug row at the bottom. */
  showSparePlug?: boolean;
  /** Unconnected plug id backing the spare drop slot. */
  sparePlugId?: string | null;
}

export type AnnotationColorToken =
  "slate" | "blue" | "emerald" | "amber" | "violet" | "rose";

/**
 * A palette token, which follows the theme, or the author's own `#rrggbb` when
 * the document holds a colour the palette does not name (an MCP client or an
 * import wrote it). Slate is the neutral default.
 */
export type AnnotationColorValue = AnnotationColorToken | `#${string}`;

/** A sticky note a person wrote beside their steps. */
export interface AnnotationCardSurfaceData {
  kind: "annotation";
  color: AnnotationColorValue;
  bodyText: string;
}

/** One reason a Graph runs here but cannot be called, and the step to blame. */
export interface GraphCallabilityNote {
  readonly kind: CallabilityIssueKind;
  readonly nodeId: string;
  readonly stepTitle: string;
  /** The rest of a sentence, starting in lower case. */
  readonly reason: string;
}

/** One port a call of the Graph has, and the step on this canvas that owns it. */
export interface GraphFramePort {
  /** The member step's own port, as its card names it. */
  readonly memberId: string;
  readonly memberPort: string;
  readonly port: CellPort;
}

/** The frame of a Graph (ADR 0041), drawn around the cards that belong to it. */
export interface GraphFrameSurfaceData {
  kind: "graph";
  graphId: string;
  name: string;
  color: AnnotationColorValue;
  /** Every step, card and note in the Graph. Empty for an empty Graph. */
  memberIds: readonly string[];
  /** Call steps elsewhere on the canvas that run this Graph. */
  callerCount: number;
  /** Empty when the Graph can be called. */
  callability: readonly GraphCallabilityNote[];
  /** What a call takes and hands back (ADR 0040), for the folded capsule. */
  ports: readonly GraphFramePort[];
}

export type CellCardSurfaceData =
  | OperatorCardSurfaceData
  | ArtifactCardSurfaceData
  | CollectionCardSurfaceData
  | AnnotationCardSurfaceData
  | GraphFrameSurfaceData;
