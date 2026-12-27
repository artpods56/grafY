import type * as React from "react";
import type { LucideIcon } from "lucide-react";

import type { NodeRegistry, NodeSpec, PlacedLibraryItem } from "@/lib/api";
import type { MessageKey } from "@/lib/i18n";

import type { ItemsOf } from "../../cell-canvas/use-node-progress";
import type { FailureAction } from "../run/failure-copy";
import type { GraphMenuModel } from "../project-bar/use-graph-menu";
import type { StoredOutput } from "../../artifacts/use-graph-outputs";
import type { TaskAssembly } from "../../authoring/task-assembly";
import type { AttentionItem, StepsModel } from "./steps/steps-model";
import type { CanvasGraphsControls } from "./steps/canvas-graphs";
import type {
  FileUse,
  ProjectFilesInput,
  ProjectFilesModel,
} from "./files/project-files-model";

/** What every panel body is handed by the panel host. */
export interface PanelContext {
  readonly workspaceId: string;
  /** Null on the unsaved draft (`/projects/new`). */
  readonly projectId: string | null;
  /** The Graph active on the canvas; null when none is, or a loose step. */
  readonly graphId: string | null;
  readonly nodeTitles: Readonly<Record<string, string>>;
  readonly registry: NodeRegistry | null;
  /** Saving to the Library and changing it are one capability. */
  readonly canSave: boolean;
  /** Bumped when a stored output may have changed, so a list reads again. */
  readonly refreshToken: number;
  /** The Data panel's inputs. The stored panel key stays compatible. */
  readonly files?: FilesPanelContext;
  /** The Runs panel's own inputs; absent in tests and the sandbox. */
  readonly runs?: RunsPanelContext;
  /** The Nodes tab's inputs; absent in tests and the sandbox. */
  readonly nodes?: NodesPanelContext;
  /** The Graphs panel's inputs, including the step outline. */
  readonly steps?: StepsPanelContext;
}

/** What the Nodes tab reads beyond the shared context. */
export interface NodesPanelContext {
  /** Whether this person can place a node on the open Graph now. */
  readonly canInsert: boolean;
  readonly insertDisabledReason?: string;
  /** Places the node where the canvas places new nodes, and selects it. */
  readonly onAddNode: (spec: NodeSpec) => void;
  /** Places a Task's whole assembly, wired, and selects it. */
  readonly onPlaceAssembly?: (assembly: TaskAssembly) => void;
  /** Opens Settings › Tool packs; absent for a person who can't manage them. */
  readonly onManagePacks?: () => void;
}

/** The Graphs panel also hosts the output index and the attention queue. */
export interface StepsPanelContext {
  readonly graphs?: CanvasGraphsControls;
  /** The Project's Graphs, and navigation between them. */
  readonly graphMenu?: GraphMenuModel;
  /** Runs all out-of-date steps on the open canvas definition. */
  readonly onRunOutOfDate?: () => void;
  /** Whether the whole-canvas Run action is currently enabled. */
  readonly canRunAll?: boolean;
  /** The outline, Needs attention and the summary, derived once per render. */
  readonly model: StepsModel;
  /** `edit_project` and the room lets this person edit now. */
  readonly canEdit: boolean;
  /** `start_run` on this Project. */
  readonly canStart: boolean;
  /** An output port's title on a step ("Transcription"). */
  readonly outputTitleOf: (nodeId: string, port: string) => string;
  /** Show on canvas: select the step and pan it into view. */
  readonly onShowStep: (nodeId: string) => void;
  /** An attention row's button (Add key, Pick an engine, Retry failed pages…). */
  readonly onAttention: (item: AttentionItem) => void;
  readonly onRunStep: (nodeId: string) => void;
  readonly onOpenLarge: (nodeId: string) => void;
  readonly onPickEngine: (nodeId: string) => void;
  readonly onAddKey: (engineNodeId: string) => void;
  readonly onRetryFailed: (nodeId: string) => void;
  readonly onShowRuns: () => void;
  readonly onOpenCall: (nodeId: string, graphId: string) => void;
  /** The confirm's words for Remove from the list; null when it can't. */
  readonly removeConfirm: (
    nodeId: string,
    itemIndex: number,
  ) => { readonly title: string; readonly body: string } | null;
  /** Remove from the list, once confirmed: one batch (§9.5). */
  readonly onRemoveFromList: (nodeId: string, itemIndex: number) => void;
  /** `output.place`: reveal the output card, or place one beside the step. */
  readonly onPlaceOutput: (nodeId: string, port: string) => void;
  /** Whether Review reads this output (text, tables, scans: §8.1). */
  readonly canReview?: (nodeId: string, port: string) => boolean;
  /** Opens Review of an output at its first item; `failed` opens on Failed. */
  readonly onReviewOutput?: (
    nodeId: string,
    port: string | null,
    options?: { readonly failed?: boolean },
  ) => void;
  /** Whether this step is a `table.apply_decisions` queue the Stage can open. */
  readonly canReviewDecisions?: (nodeId: string) => boolean;
  /** Opens the step's decision queue in the Stage. */
  readonly onReviewDecisions?: (nodeId: string) => void;
  /** `output.saveToLibrary` for a single stored output, auto-named. */
  readonly onSaveOutput: (nodeId: string, output: StoredOutput) => void;
  readonly onAddStep: () => void;
  readonly onAddFiles: () => void;
}

/** What the Data panel reads beyond the shared context. */
export interface FilesPanelContext {
  /** Project data before applying the panel's filter and search. */
  readonly model: ProjectFilesModel;
  /** The same inputs, for the panel's own filter and search. */
  readonly modelInput: ProjectFilesInput;
  /** The Library's items by artifact id (thumbnails, Place, Open original). */
  readonly itemsById: ReadonlyMap<string, PlacedLibraryItem>;
  readonly loading: boolean;
  /** `edit_project` and the room lets this person edit now. */
  readonly canEdit: boolean;
  /** The upload's words ("Uploading 3 of 14…"), or null. */
  readonly uploading: string | null;
  readonly offline: boolean;
  /** Show where it's used: one use (a row's click). */
  readonly onShowUse: (use: FileUse) => void;
  /** Show where it's used: the first use of an artifact. */
  readonly onShowUses: (artifactId: string) => void;
  /** `files.place`: at the visible centre, selected. */
  readonly onPlace: (items: readonly PlacedLibraryItem[]) => void;
  /** `files.rename` through the Library (B2); rejects when refused. */
  readonly onRename: (artifactId: string, name: string) => Promise<void>;
  /** Change a live output card's title, leaving Library items untouched. */
  readonly onNameResult?:
    ((cardId: string, title: string | null) => void) | undefined;
  readonly onAddFiles: () => void;
  readonly onAddFolder: (() => void) | null;
  /** `files.useInStep`: the Use in a step dialog for these files. */
  readonly onUseInStep: (
    items: readonly PlacedLibraryItem[],
    sourceCardId?: string | null,
  ) => void;
}

/** What the Runs panel reads beyond the shared context (§7.3). */
export interface RunsPanelContext {
  /** Bumped by the room on `run.started` / `run.finished`. */
  readonly revision: number;
  /** True while the room carries Run pushes (no poll needed). */
  readonly live: boolean;
  readonly offline: boolean;
  readonly currentUserId: string | null;
  readonly graphNames: Readonly<Record<string, string>>;
  /** `start_run`: Run, Run again. */
  readonly canStart: boolean;
  /** Whether a Run of the whole canvas can be repeated now. */
  readonly canRepeatAll?: boolean;
  /** Whether a Run of this Graph can be repeated now. */
  readonly canRepeatGraph?: (graphId: string) => boolean;
  /** `cancel_run`: Stop on others' Runs too. */
  readonly canCancel: boolean;
  /** This tab's active Runs across the Project. */
  readonly ownRunIds: ReadonlySet<string>;
  /** Bumped when a running indicator asks an open panel to show All graphs. */
  readonly allGraphsRequest?: number;
  readonly cancellingRunIds: ReadonlySet<string>;
  /**
   * The working mapped steps of each active Run on the canvas, with their
   * items (§7.2: "57 of 200 items"). Absent where nothing counts.
   */
  readonly itemsByRun?: ReadonlyMap<string, readonly RunItemsProgress[]>;
  readonly getItemsByRun?: (
    itemsOf: ItemsOf,
  ) => ReadonlyMap<string, readonly RunItemsProgress[]>;
  readonly onStop: (runId: string) => void;
  /** Run the out-of-date steps (the empty state's Run). */
  readonly onRun: () => void;
  /**
   * Run these steps again (`runs.runAgain`). With no steps, the whole Graph, or
   * the whole canvas when `graphId` is null.
   */
  readonly onRunAgain: (
    graphId: string | null,
    nodeIds: readonly string[],
  ) => void;
  readonly onFeedback?: () => void;
  /**
   * A failed Run's action on the canvas (§7.4): Add key, Pick an engine,
   * Show step. Absent where the panel cannot act (tests, sandbox).
   */
  readonly onFailureAction?: (request: RunFailureActionRequest) => void;
  /**
   * The canvas's steps, in Steps order, with the output Review opens
   * (null when none is reviewable): what an expanded Run asks the output
   * history about (B7). Absent where the panel cannot open Review.
   */
  readonly historySteps?: readonly {
    readonly typeId?: string;
    readonly nodeId: string;
    readonly reviewPort: string | null;
  }[];
  readonly onShowStep?: (nodeId: string) => void;
  /** Open output: that Run's output, read-only in Review. */
  readonly onOpenOutput?: (
    nodeId: string,
    port: string,
    entryId: string,
  ) => void;
  /** Compare with now: Review with that Run's output beside the current one. */
  readonly onCompareWithNow?: (
    nodeId: string,
    port: string,
    entryId: string,
  ) => void;
}

/** One mapped step's items, as a Runs row shows them. */
export interface RunItemsProgress {
  readonly nodeId: string;
  readonly step: string;
  readonly done: number;
  readonly total: number;
}

/** What a failed Run's action button asks the Workbench to do. */
export interface RunFailureActionRequest {
  readonly action: FailureAction;
  /** The failed step, when the Run named it. */
  readonly nodeId: string | null;
  /** The engine a key failure names. */
  readonly engineNodeId: string | null;
}

/** The facts a badge is read from (§4 F5). Later slices add their own. */
export interface PanelBadgeState {
  /** A Run is active in this Project. */
  readonly running: boolean;
  /** Steps › Needs attention rows (§7.5 badge "⚠ n"). */
  readonly attention?: number;
  /** Files are uploading (§9.1: the Files item's ring). */
  readonly uploading?: boolean;
}

/** A badge on an activity-bar item: a working ring, or a count. */
export type PanelBadge =
  | { readonly kind: "ring" }
  | { readonly kind: "count"; readonly count: number };

/**
 * One panel view. Each lives in its own folder (`files/`, `steps/`, `runs/`),
 * so a slice that rebuilds a panel changes only that folder's `index.tsx`, and
 * the activity bar reads its badge from here instead of being edited.
 */
export interface PanelModule {
  readonly titleKey: MessageKey;
  readonly icon: LucideIcon;
  readonly Body: React.ComponentType<PanelContext>;
  readonly badge?: (state: PanelBadgeState) => PanelBadge | null;
}
