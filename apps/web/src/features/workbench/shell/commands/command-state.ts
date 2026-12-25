import { t, type MessageKey } from "@/lib/i18n";

import { isCommandId, type CommandId } from "./registry";
import type { CommandState } from "./types";

/** What is held, as §6.3 sorts it. */
export type SelectionKind =
  | "none"
  | "step"
  | "engine"
  | "file"
  | "list"
  | "output"
  | "note"
  | "pipe"
  | "many";

/** The facts about one card that sort a selection. */
export interface SelectedCardFacts {
  readonly kind:
    "step" | "engine" | "file" | "list" | "output" | "note" | "other";
  readonly canDuplicate: boolean;
  readonly hasPorts: boolean;
  readonly hasOutput: boolean;
  /** A step with an empty required engine input. */
  readonly needsEngine: boolean;
  /** An artifact card with something to download. */
  readonly downloadable: boolean;
  readonly inLibrary: boolean;
}

export interface SelectionFacts {
  readonly kind: SelectionKind;
  readonly canDuplicate: boolean;
  readonly cardCount: number;
  readonly pipeCount: number;
  /** Held steps that can run (not engines). */
  readonly stepCount: number;
  /** The one held card, when exactly one card is held. */
  readonly card: SelectedCardFacts | null;
}

/** Sorts what is held into one §6.3 row. */
export function classifySelection(
  cards: readonly SelectedCardFacts[],
  pipeCount: number,
): SelectionFacts {
  const stepCount = cards.filter((card) => card.kind === "step").length;
  const [only] = cards;
  if (cards.length === 0) {
    return {
      kind: pipeCount === 1 ? "pipe" : pipeCount > 1 ? "many" : "none",
      canDuplicate: false,
      cardCount: 0,
      pipeCount,
      stepCount,
      card: null,
    };
  }
  if (cards.length === 1 && only && pipeCount === 0) {
    return {
      kind: only.kind === "other" ? "note" : only.kind,
      canDuplicate: only.canDuplicate,
      cardCount: 1,
      pipeCount,
      stepCount,
      card: only,
    };
  }
  return {
    kind: "many",
    canDuplicate: cards.every((card) => card.canDuplicate),
    cardCount: cards.length,
    pipeCount,
    stepCount,
    card: cards.length === 1 && only ? only : null,
  };
}

/** Everything the enable logic reads (§6.1 rule 1: it exists once, here). */
export interface CommandContext {
  readonly editArea?: { label: string; run: () => void };
  readonly selection: SelectionFacts;
  /** Cards on the open Graph. */
  readonly cardCount: number;
  /** `localAuthoringEnabled`: this person may edit the open Graph now. */
  readonly authoring: boolean;
  readonly registryReady: boolean;
  readonly canvasReady: boolean;
  readonly running?: boolean;
  /** The selection model's verdict on Run for the held steps. */
  readonly runSelectedDisabled: boolean;
  /**
   * The Run button (§7.1): whether this person may start a Run at all, and
   * whether the button would run something now (n ≥ 1, saved).
   */
  readonly run: {
    readonly canStart: boolean;
    readonly outOfDate: boolean;
    readonly graphLabel?: string;
    /** Your own Run is active: Stop. */
    readonly ownRunActive: boolean;
    /** Why Run can't start now, from the catalog. */
    readonly reasonKey: MessageKey | null;
    /** The held step's or engine's key is missing (Add key). */
    readonly selectedNeedsKey: boolean;
    /** A step's last failure is `items_failed`: Retry failed pages. */
    readonly retryFailed?: boolean;
  };
  /** Present when the selection can be grouped; `disabled` says why not. */
  readonly group: {
    readonly disabled: boolean;
    readonly title?: string;
  } | null;
  readonly canTidySelection: boolean;
  readonly canCleanUpCanvas: boolean;
  /** Present when one step is held (copy and paste of its settings). */
  readonly settings: {
    readonly canCopy: boolean;
    readonly canPaste: boolean;
    readonly pasteTitle: string;
  } | null;
  /** `edit_project`: Save to Library. */
  readonly canEditProject: boolean;
  /** The one held step calls another Graph. */
  readonly selectedIsCall: boolean;
  /** The one held step is a Compose map, which takes another layer. */
  readonly selectedIsComposeMap?: boolean;
  /** The catalog has the map layer steps: "Add map layer" is offered. */
  readonly canAddGisLayer?: boolean;
  /** The open Graph was reached through a call step: the caller's name. */
  readonly callerName: string | null;
  /** Graphs can be switched now (every edit confirmed). */
  readonly canSwitchGraph: boolean;
  /** An Operator, or a development build. */
  readonly devTools: boolean;
  /** The Canvas lab is available to this person. */
  readonly canvasLab: boolean;
  /** A saved Project: its Runs and a link to this view exist. */
  readonly projectSaved: boolean;
  readonly canCopyLink: boolean;
  /** A save by hand of the draft does something (`canManualSave`). */
  readonly canManualSaveDraft?: boolean;
  /**
   * Review mode (§8): whether it is open, and whether the selection has an
   * output Review reads. Absent reads as closed with nothing to review.
   */
  readonly review?: {
    readonly open: boolean;
    readonly selection: boolean;
    /** A correction is being edited: ⌘↵ saves it rather than running. */
    readonly editing?: boolean;
  };
}

/**
 * What still runs while Review is open: Run, the panels, Graphs, Help and
 * Review's own. Everything that edits or moves the canvas is hidden, so a key
 * pressed in Review never changes the canvas underneath (§14 R14).
 */
const IN_REVIEW = new Set<string>([
  "run.outOfDate",
  "run.stop",
  "run.retryFailed",
  "runs.runAgain",
  "project.copyLink",
  "graph.switch",
  "graph.back",
  "panel.files",
  "panel.nodes",
  "panel.steps",
  "panel.runs",
  "panel.toggle",
  "mode.review",
  "review.next",
  "review.prev",
  "review.close",
  "review.check",
  "review.edit",
  "review.save",
  "review.saveNext",
  "app.help.shortcuts",
]);

const HIDDEN: CommandState = { visible: false, enabled: false };

function shown(
  enabled: boolean,
  reason?: MessageKey | string,
  label?: string,
): CommandState {
  if (enabled) return label ? { visible: true, enabled, label } : SHOWN;
  const state: { -readonly [K in keyof CommandState]: CommandState[K] } = {
    visible: true,
    enabled: false,
  };
  if (reason) {
    if (isReasonKey(reason)) state.reasonKey = reason;
    else state.reasonText = reason;
  }
  if (label) state.label = label;
  return state;
}

const SHOWN: CommandState = { visible: true, enabled: true };

const REASON_KEYS = new Set<string>([
  "canvas.reason.readOnly",
  "canvas.reason.noCards",
  "canvas.reason.notRunnable",
  "canvas.reason.inLibrary",
  "canvas.reason.loading",
  "graph.switch.blocked",
  "run.disabled.saving",
  "run.disabled.draft",
  "run.disabled.viewer",
  "run.button.upToDate",
]);

function isReasonKey(value: string): value is MessageKey {
  return REASON_KEYS.has(value);
}

/** The first reason an edit cannot happen now, if any. */
function editBlocker(ctx: CommandContext): MessageKey | undefined {
  if (!ctx.authoring) return "canvas.reason.readOnly";
  return undefined;
}

/**
 * Every command's state for one moment (§6.2 "Enabled when", §6.3). The dock,
 * the selection section, the context menu, the keymap and the shortcuts
 * dialog all read this one table, so they never disagree.
 */
export function commandStates(
  ctx: CommandContext,
): Readonly<Record<CommandId, CommandState>> {
  const states = canvasCommandStates(ctx);
  if (!ctx.review?.open) return states;
  const out = { ...states };
  for (const id of Object.keys(out) as CommandId[]) {
    if (!IN_REVIEW.has(id)) out[id] = HIDDEN;
  }
  // ⌘↵ runs in Review, except in the editor, where it saves and goes on.
  if (ctx.review.editing) out["run.outOfDate"] = HIDDEN;
  return out;
}

function canvasCommandStates(
  ctx: CommandContext,
): Record<CommandId, CommandState> {
  const sel = ctx.selection;
  const card = sel.card;
  const one = sel.cardCount === 1 && sel.pipeCount === 0 ? card : null;
  const held = sel.cardCount > 0;
  const edit = editBlocker(ctx);
  const addBlocker =
    edit ?? (ctx.registryReady ? undefined : "canvas.reason.loading");

  const runLabel =
    sel.stepCount > 1
      ? t("selection.runCount", { count: sel.stepCount })
      : t("selection.run");
  const saveBlocker =
    ctx.run.reasonKey === "run.disabled.saving" ||
    ctx.run.reasonKey === "run.disabled.draft"
      ? ctx.run.reasonKey
      : undefined;
  const runReason =
    saveBlocker ??
    (ctx.registryReady ? "canvas.reason.notRunnable" : "canvas.reason.loading");

  const tidyWhole = sel.kind === "none";
  const tidyEnabled =
    !edit && (tidyWhole ? ctx.canCleanUpCanvas : ctx.canTidySelection);
  const tidyReason =
    edit ?? (ctx.cardCount < 2 ? "canvas.reason.noCards" : undefined);

  return {
    "canvas.addStep": shown(!addBlocker, addBlocker),
    "canvas.addNextStep":
      one?.hasOutput && one.kind !== "note"
        ? shown(!addBlocker, addBlocker)
        : HIDDEN,
    "canvas.addFiles": shown(!edit, edit),
    "canvas.addGisLayer": ctx.canAddGisLayer
      ? shown(!addBlocker, addBlocker)
      : HIDDEN,
    "canvas.addNote": shown(!edit, edit),
    "canvas.addSection": shown(!edit, edit),
    "canvas.writeValue": shown(!edit, edit),
    "canvas.tidyUp":
      tidyWhole || sel.cardCount > 1 ? shown(tidyEnabled, tidyReason) : HIDDEN,
    "canvas.selectAll": shown(ctx.cardCount > 0, "canvas.reason.noCards"),
    "canvas.selectTool": shown(ctx.canvasReady),
    "canvas.handTool": shown(ctx.canvasReady),
    "canvas.fit": shown(ctx.canvasReady),
    "canvas.zoomIn": shown(ctx.canvasReady),
    "canvas.zoomOut": shown(ctx.canvasReady),
    "canvas.zoomReset": shown(ctx.canvasReady),
    "canvas.show": held ? shown(ctx.canvasReady) : HIDDEN,
    "project.copyLink": ctx.canCopyLink ? SHOWN : HIDDEN,
    "project.save": ctx.projectSaved
      ? HIDDEN
      : shown(Boolean(ctx.canManualSaveDraft)),
    "dev.layoutSettings": ctx.devTools
      ? shown(!edit && ctx.canCleanUpCanvas, tidyReason)
      : HIDDEN,
    "dev.canvasLab": ctx.devTools && ctx.canvasLab ? SHOWN : HIDDEN,

    "run.selected":
      sel.stepCount > 0 && ctx.run.canStart
        ? shown(!ctx.runSelectedDisabled && !saveBlocker, runReason, runLabel)
        : HIDDEN,
    "run.outOfDate": ctx.run.canStart
      ? shown(
          ctx.run.outOfDate && !saveBlocker,
          ctx.run.reasonKey ?? "run.button.upToDate",
          ctx.run.graphLabel,
        )
      : HIDDEN,
    "run.stop": ctx.run.ownRunActive ? SHOWN : HIDDEN,
    "run.retryFailed":
      ctx.run.canStart && ctx.run.retryFailed
        ? shown(!saveBlocker, saveBlocker)
        : HIDDEN,
    "runs.runAgain": ctx.run.canStart
      ? shown(!saveBlocker, saveBlocker)
      : HIDDEN,
    "step.editArea":
      (one?.kind === "step" || one?.kind === "output") && ctx.editArea
        ? shown(true, undefined, ctx.editArea.label)
        : HIDDEN,
    "canvas.openLarge":
      held &&
      sel.pipeCount === 0 &&
      sel.cardCount <= 2 &&
      sel.kind !== "note" &&
      sel.kind !== "many"
        ? SHOWN
        : HIDDEN,
    "canvas.review": ctx.review?.selection && one ? SHOWN : HIDDEN,
    "canvas.connect": one?.hasPorts ? shown(!edit, edit) : HIDDEN,
    "step.pickEngine":
      one?.kind === "step" && one.needsEngine ? shown(!edit, edit) : HIDDEN,
    "step.addKey":
      (one?.kind === "step" || one?.kind === "engine") &&
      ctx.run.selectedNeedsKey
        ? SHOWN
        : HIDDEN,
    // The Replace step flow arrives with its dialog (later).
    "step.replace": HIDDEN,
    "step.copySettings": ctx.settings
      ? shown(ctx.settings.canCopy, edit)
      : HIDDEN,
    "step.pasteSettings": ctx.settings
      ? shown(ctx.settings.canPaste, ctx.settings.pasteTitle || edit)
      : HIDDEN,
    // Refresh needs `refresh_node`, which no web surface calls yet.
    "step.refresh": HIDDEN,
    "canvas.group": ctx.group
      ? shown(!ctx.group.disabled, ctx.group.title ?? edit)
      : HIDDEN,
    "canvas.ungroup": one?.kind === "list" ? shown(!edit, edit) : HIDDEN,
    "output.download": one?.downloadable ? SHOWN : HIDDEN,
    "output.saveToLibrary":
      one &&
      (one.kind === "file" || one.kind === "output") &&
      ctx.canEditProject
        ? shown(!one.inLibrary, "canvas.reason.inLibrary")
        : HIDDEN,
    // Row actions of the Steps panel: editing the canvas.
    "output.place": shown(!edit, edit),
    "output.removeFromList": shown(!edit, edit),
    // Files panel rows (§6.2): browsing is open to everyone, changes are edits.
    "files.place": shown(!edit, edit),
    "files.useInStep":
      one && (one.kind === "file" || one.kind === "list")
        ? shown(!edit, edit)
        : HIDDEN,
    "files.showUses": SHOWN,
    "files.open": SHOWN,
    "files.download": SHOWN,
    "files.rename": ctx.canEditProject ? SHOWN : HIDDEN,
    "files.move": ctx.canEditProject ? SHOWN : HIDDEN,
    "files.delete": ctx.canEditProject ? SHOWN : HIDDEN,
    "canvas.comment": held && sel.kind !== "note" ? shown(!edit, edit) : HIDDEN,
    "canvas.duplicate": held && sel.canDuplicate ? shown(!edit, edit) : HIDDEN,
    "canvas.editConnection": sel.kind === "pipe" ? shown(!edit, edit) : HIDDEN,
    "canvas.removeConnection":
      sel.kind === "pipe" ? shown(!edit, edit) : HIDDEN,
    "canvas.delete":
      held || sel.pipeCount > 1
        ? shown(!edit && ctx.canvasReady, edit)
        : HIDDEN,
    "canvas.clearSelection": held || sel.pipeCount > 0 ? SHOWN : HIDDEN,

    "graph.switch": ctx.projectSaved ? SHOWN : HIDDEN,
    "panel.files": SHOWN,
    "panel.nodes": SHOWN,
    "panel.steps": SHOWN,
    "panel.runs": SHOWN,
    "panel.toggle": SHOWN,
    "graph.openCall":
      one?.kind === "step" && ctx.selectedIsCall
        ? shown(ctx.canSwitchGraph, "graph.switch.blocked")
        : HIDDEN,
    "graph.back":
      ctx.callerName !== null
        ? shown(
            ctx.canSwitchGraph,
            "graph.switch.blocked",
            t("graph.back", { caller: ctx.callerName }),
          )
        : HIDDEN,

    "mode.review": SHOWN,
    "review.next": ctx.review?.open ? SHOWN : HIDDEN,
    "review.prev": ctx.review?.open ? SHOWN : HIDDEN,
    "review.close": ctx.review?.open ? SHOWN : HIDDEN,
    "review.check": ctx.review?.open ? SHOWN : HIDDEN,
    "review.edit": ctx.review?.open ? SHOWN : HIDDEN,
    "review.save": ctx.review?.open ? SHOWN : HIDDEN,
    "review.saveNext": ctx.review?.open ? SHOWN : HIDDEN,

    "app.help.shortcuts": SHOWN,
    "app.settings": SHOWN,
  };
}

/**
 * §6.3: the selection's primary commands, in order, then the rest for ⋯ /
 * More. Commands that are hidden now, or that a later slice registers, drop
 * out.
 */
const LAYOUTS: Record<
  Exclude<SelectionKind, "none">,
  { readonly primary: readonly string[]; readonly more: readonly string[] }
> = {
  step: {
    primary: [
      "step.editArea",
      "run.selected",
      "canvas.openLarge",
      "canvas.review",
      "canvas.connect",
    ],
    more: [
      "graph.openCall",
      "canvas.addNextStep",
      "step.pickEngine",
      "step.addKey",
      "step.replace",
      "step.copySettings",
      "step.pasteSettings",
      "step.refresh",
      "canvas.duplicate",
      "canvas.comment",
      "canvas.delete",
    ],
  },
  engine: {
    primary: [
      "step.addKey",
      "canvas.connect",
      "canvas.openLarge",
      "canvas.delete",
    ],
    more: ["canvas.duplicate", "canvas.comment"],
  },
  file: {
    primary: ["files.useInStep", "canvas.addNextStep", "canvas.openLarge"],
    more: [
      "output.download",
      "output.saveToLibrary",
      "canvas.duplicate",
      "canvas.comment",
      "canvas.delete",
    ],
  },
  list: {
    primary: [
      "files.useInStep",
      "canvas.addNextStep",
      "canvas.openLarge",
      "canvas.ungroup",
    ],
    more: [
      "output.download",
      "canvas.duplicate",
      "canvas.comment",
      "canvas.delete",
    ],
  },
  output: {
    primary: [
      "step.editArea",
      "canvas.review",
      "canvas.openLarge",
      "output.download",
    ],
    more: [
      "output.saveToLibrary",
      "output.edit",
      "canvas.comment",
      "canvas.delete",
    ],
  },
  note: { primary: ["canvas.duplicate", "canvas.delete"], more: [] },
  pipe: {
    primary: ["canvas.editConnection", "canvas.removeConnection"],
    more: [],
  },
  many: {
    primary: ["run.selected", "canvas.group", "canvas.tidyUp", "canvas.delete"],
    more: [
      "canvas.duplicate",
      "canvas.comment",
      "step.copySettings",
      "canvas.show",
    ],
  },
};

export interface SelectionLayout {
  readonly primary: readonly CommandId[];
  readonly more: readonly CommandId[];
}

export function selectionLayout(
  ctx: CommandContext,
  states: Readonly<Record<CommandId, CommandState>>,
): SelectionLayout {
  const { kind } = ctx.selection;
  if (kind === "none") return { primary: [], more: [] };
  const layout = LAYOUTS[kind];
  const visible = (ids: readonly string[]) =>
    ids.filter((id): id is CommandId => isCommandId(id) && states[id].visible);
  let primary = visible(layout.primary);
  let more = visible(layout.more);
  if (ctx.selectedIsComposeMap && kind === "step") {
    more = [...visible(["canvas.addGisLayer"]), ...more];
  }
  // A step that needs an engine shows Pick an engine where Review would be.
  if (kind === "step" && states["step.pickEngine"].visible) {
    const at = primary.indexOf("canvas.connect");
    primary = [
      ...primary.slice(0, at < 0 ? primary.length : at),
      "step.pickEngine",
      ...(at < 0 ? [] : primary.slice(at)),
    ];
    more = more.filter((id) => id !== "step.pickEngine");
  }
  return { primary, more };
}

/** The words a disabled command shows for why. */
export function commandReason(state: CommandState): string | undefined {
  if (state.enabled) return undefined;
  if (state.reasonKey) return t(state.reasonKey as "canvas.reason.readOnly");
  return state.reasonText;
}
