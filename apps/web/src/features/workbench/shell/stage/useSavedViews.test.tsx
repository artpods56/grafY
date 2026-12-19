// @vitest-environment jsdom

import * as React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactViewerCanvasState } from "../../artifacts/artifact-viewer";
import { renderHook } from "../../test/renderHook";
import type { PaneSourceOption } from "./pane-source-options";
import type { StageView } from "./stage-types";
import {
  MAX_SAVED_VIEWS,
  stageViewToPresentation,
  type SavedPresentationView,
} from "./stage-views-adapter";
import { useSavedViews, type UseSavedViewsInput } from "./useSavedViews";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function outputView(id: string, nodeId = "match", port = "places"): StageView {
  return {
    id,
    root: { kind: "leaf", paneId: "pa" },
    panes: {
      pa: { id: "pa", source: { kind: "output", nodeId, port } },
    },
    activePaneId: "pa",
    maximizedPaneId: null,
    coordinator: null,
  };
}

function queueView(id: string, nodeId = "dq-1"): StageView {
  return {
    id,
    root: { kind: "leaf", paneId: "pa" },
    panes: { pa: { id: "pa", source: { kind: "decision-queue", nodeId } } },
    activePaneId: "pa",
    maximizedPaneId: null,
    coordinator: { kind: "decision-queue", nodeId },
  };
}

function savedOf(view: StageView, title: string, id?: string) {
  const saved = stageViewToPresentation(view, title, id ? { id } : undefined);
  if (!saved) throw new Error("expected a saved view");
  return saved;
}

interface Harness {
  readonly props: (
    overrides?: Partial<UseSavedViewsInput>,
  ) => UseSavedViewsInput;
  readonly commitArtifactViewers: ReturnType<typeof vi.fn>;
  readonly openSavedView: ReturnType<typeof vi.fn>;
  readonly dismissStage: ReturnType<typeof vi.fn>;
  readonly openSingle: ReturnType<typeof vi.fn>;
  readonly clearEmptyReview: ReturnType<typeof vi.fn>;
  readonly guardDecisions: ReturnType<typeof vi.fn>;
  readonly state: () => ArtifactViewerCanvasState;
  readonly setCommitted: (committed: boolean) => void;
}

function makeHarness(
  savedViews: readonly SavedPresentationView[] = [],
  stageView: StageView | null = outputView("adhoc-1"),
): Harness {
  let state: ArtifactViewerCanvasState = {
    nodes: [],
    edges: [],
    bindings: [],
    annotations: [],
    views: [...savedViews],
  };
  let committed = true;
  const commitArtifactViewers = vi.fn(
    (
      updater: (
        current: ArtifactViewerCanvasState,
      ) => ArtifactViewerCanvasState,
    ) => {
      state = updater(state);
      return committed;
    },
  );
  const openSavedView = vi.fn();
  const dismissStage = vi.fn();
  const openSingle = vi.fn();
  const clearEmptyReview = vi.fn();
  const guardDecisions = vi.fn();
  const props = (
    overrides: Partial<UseSavedViewsInput> = {},
  ): UseSavedViewsInput => ({
    stageView,
    savedViews: state.views,
    artifactViewers: state,
    paneModes: {},
    stageOptions: [] as PaneSourceOption[],
    canEditProject: true,
    localAuthoringEnabled: true,
    decisionQueueNodeId: null,
    commitArtifactViewers,
    session: { openSavedView, dismissStage, openSingle },
    clearEmptyReview,
    guardDecisions,
    createId: () => "fixed",
    ...overrides,
  });
  return {
    props,
    commitArtifactViewers,
    openSavedView,
    dismissStage,
    openSingle,
    clearEmptyReview,
    guardDecisions,
    state: () => state,
    setCommitted: (next: boolean) => {
      committed = next;
    },
  };
}

async function renderViews(
  harness: Harness,
  overrides?: Partial<UseSavedViewsInput>,
) {
  return renderHook(
    (props: UseSavedViewsInput) => useSavedViews(props),
    harness.props(overrides),
  );
}

describe("useSavedViews", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("derives the active saved view, dirty flag, editability and suggested title", async () => {
    const view = { ...outputView("view-1"), title: "Stage draft" };
    const saved = savedOf(view, "My view");
    const harness = makeHarness([saved], view);
    const rendered = await renderViews(harness, { stageView: view });

    expect(rendered.result.current.activeSavedView).toEqual(saved);
    expect(rendered.result.current.activeViewDirty).toBe(false);
    expect(rendered.result.current.canEditViews).toBe(true);
    expect(rendered.result.current.savedViewTitles).toEqual(["My view"]);
    expect(rendered.result.current.suggestedSaveTitle).toBe("Stage draft");
  });

  it("reads an ad-hoc view as no active saved view, and a changed view as dirty", async () => {
    const adhoc = outputView("adhoc-1");
    const harness = makeHarness([], adhoc);
    const rendered = await renderViews(harness, { stageView: adhoc });
    expect(rendered.result.current.activeSavedView).toBeNull();
    expect(rendered.result.current.activeViewDirty).toBe(false);
    expect(rendered.result.current.suggestedSaveTitle).toBe("View");

    const savedView = outputView("view-1");
    const saved = savedOf(savedView, "My view");
    const dirtyView = outputView("view-1", "other", "out");
    const harness2 = makeHarness([saved], dirtyView);
    const rendered2 = await renderViews(harness2, { stageView: dirtyView });
    expect(rendered2.result.current.activeSavedView).toEqual(saved);
    expect(rendered2.result.current.activeViewDirty).toBe(true);
  });

  it("numbers the suggested title past taken titles, and is blank without a view", async () => {
    const view = { ...outputView("adhoc-1"), title: "Draft" };
    const harness = makeHarness([savedOf(outputView("x"), "Draft")], view);
    const rendered = await renderViews(harness, { stageView: view });
    expect(rendered.result.current.suggestedSaveTitle).toBe("Draft 2");

    const closed = makeHarness([], null);
    const renderedClosed = await renderViews(closed, { stageView: null });
    expect(renderedClosed.result.current.suggestedSaveTitle).toBe("");
    expect(renderedClosed.result.current.activeSavedView).toBeNull();
  });

  it("switches to a view that keeps the open review without asking", async () => {
    const queueSaved = savedOf(queueView("x"), "Review", "view-dq");
    const harness = makeHarness([queueSaved], outputView("view-1"));
    const rendered = await renderViews(harness, {
      decisionQueueNodeId: "dq-1",
    });

    await React.act(async () => {
      rendered.result.current.selectSavedView("view-dq");
    });
    expect(harness.clearEmptyReview).toHaveBeenCalledTimes(1);
    expect(harness.guardDecisions).not.toHaveBeenCalled();
    expect(harness.openSavedView).toHaveBeenCalledWith(queueSaved);
  });

  it("guards a switch that would drop the open review", async () => {
    const plain = savedOf(outputView("x"), "Plain", "view-plain");
    const harness = makeHarness([plain], outputView("view-1"));
    const rendered = await renderViews(harness, {
      decisionQueueNodeId: "dq-1",
    });

    await React.act(async () => {
      rendered.result.current.selectSavedView("view-plain");
    });
    expect(harness.guardDecisions).toHaveBeenCalledTimes(1);
    expect(harness.openSavedView).not.toHaveBeenCalled();
    const proceed = harness.guardDecisions.mock.calls[0]?.[0] as () => void;
    await React.act(async () => {
      proceed();
    });
    expect(harness.openSavedView).toHaveBeenCalledWith(plain);
  });

  it("keeps the open view's tab on a reselect, and ignores unknown views", async () => {
    const view = outputView("view-1");
    const saved = savedOf(view, "My view");
    const harness = makeHarness([saved], view);
    const rendered = await renderViews(harness, { stageView: view });

    await React.act(async () => {
      rendered.result.current.selectSavedView("view-1");
      rendered.result.current.selectSavedView("view-missing");
    });
    expect(harness.clearEmptyReview).toHaveBeenCalledTimes(1);
    expect(harness.guardDecisions).not.toHaveBeenCalled();
    expect(harness.openSavedView).not.toHaveBeenCalled();
  });

  it("saves a new view and opens it, but not past MAX_SAVED_VIEWS", async () => {
    const view = outputView("adhoc-1");
    const harness = makeHarness([], view);
    const rendered = await renderViews(harness, { stageView: view });

    await React.act(async () => {
      rendered.result.current.saveNewView("  Fresh  ");
    });
    expect(harness.commitArtifactViewers).toHaveBeenCalledTimes(1);
    const saved = harness.state().views[0];
    expect(saved?.id).toBe("view-fixed");
    expect(saved?.title).toBe("Fresh");
    expect(harness.openSavedView).toHaveBeenCalledWith(saved);

    // A full presentation saves nothing.
    const full = Array.from({ length: MAX_SAVED_VIEWS }, (_, index) =>
      savedOf(outputView(`x${index}`), `View ${index}`, `view-${index}`),
    );
    const harnessFull = makeHarness(full, view);
    const renderedFull = await renderViews(harnessFull, { stageView: view });
    await React.act(async () => {
      renderedFull.result.current.saveNewView("One too many");
    });
    expect(harnessFull.commitArtifactViewers).not.toHaveBeenCalled();

    // A refused commit does not open anything.
    const harnessRefused = makeHarness([], view);
    harnessRefused.setCommitted(false);
    const renderedRefused = await renderViews(harnessRefused, {
      stageView: view,
    });
    await React.act(async () => {
      renderedRefused.result.current.saveNewView("Refused");
    });
    expect(harnessRefused.commitArtifactViewers).toHaveBeenCalledTimes(1);
    expect(harnessRefused.openSavedView).not.toHaveBeenCalled();
  });

  it("follows a named result on save and on update without flagging an unchanged layout", async () => {
    const artifactViewers = {
      nodes: [
        {
          id: "card-places",
          position: { x: 10, y: 30 },
          data: { title: "Named places", mode: "table", layout: null },
        },
      ],
      edges: [
        {
          id: "feed",
          source: "match",
          target: "card-places",
          data: { sourcePortName: "places" },
        },
      ],
    };
    const harness = makeHarness();
    const rendered = await renderViews(harness, { artifactViewers });
    await React.act(async () =>
      rendered.result.current.saveNewView("Compare places"),
    );
    const saved = harness.state().views[0]!;
    expect(saved.panes[0]?.source).toEqual({
      kind: "card",
      card_id: "card-places",
    });
    expect(harness.openSavedView).toHaveBeenCalledWith(saved);

    const update = makeHarness([saved], outputView(saved.id));
    const active = await renderViews(update, { artifactViewers });
    expect(active.result.current.activeViewDirty).toBe(false);
    await React.act(async () => active.result.current.updateActiveView());
    expect(update.state().views).toEqual([saved]);
    expect(update.openSavedView).toHaveBeenCalledWith(saved);
  });

  it("cannot change shared views through a read-only session", async () => {
    const view = outputView("view-places");
    const saved = savedOf(view, "Places");
    const harness = makeHarness([saved], view);
    const rendered = await renderViews(harness, { canEditProject: false });
    expect(rendered.result.current.canEditViews).toBe(false);
    await React.act(async () => {
      const actions = rendered.result.current;
      actions.saveNewView("Other");
      actions.updateActiveView();
      actions.renameView(saved.id, "Changed");
      actions.duplicateView(saved.id);
      actions.duplicateViewNow(saved.id);
      actions.deleteView(saved.id);
      actions.deleteViewNow(saved.id);
    });
    expect(harness.commitArtifactViewers).not.toHaveBeenCalled();
    expect(harness.state().views).toEqual([saved]);
  });

  it("updates and resets only the active saved view", async () => {
    const view = outputView("view-1");
    const saved = savedOf(view, "My view");
    const harness = makeHarness([saved], view);
    const rendered = await renderViews(harness, { stageView: view });

    await React.act(async () => {
      rendered.result.current.updateActiveView();
    });
    expect(harness.commitArtifactViewers).toHaveBeenCalledTimes(1);
    expect(harness.state().views).toHaveLength(1);
    expect(harness.state().views[0]?.id).toBe("view-1");

    await React.act(async () => {
      rendered.result.current.resetActiveView();
    });
    expect(harness.openSavedView).toHaveBeenCalledWith(saved);

    const adhoc = makeHarness([], outputView("adhoc-1"));
    const renderedAdhoc = await renderViews(adhoc, {
      stageView: outputView("adhoc-1"),
    });
    await React.act(async () => {
      renderedAdhoc.result.current.updateActiveView();
      renderedAdhoc.result.current.resetActiveView();
    });
    expect(adhoc.commitArtifactViewers).not.toHaveBeenCalled();
    expect(adhoc.openSavedView).not.toHaveBeenCalled();
  });

  it("trims and truncates a renamed title, and refuses a blank one", async () => {
    const saved = savedOf(outputView("x"), "Old", "view-1");
    const harness = makeHarness([saved]);
    const rendered = await renderViews(harness);

    await React.act(async () => {
      rendered.result.current.renameView("view-1", "  New title  ");
    });
    expect(harness.state().views[0]?.title).toBe("New title");

    const long = "x".repeat(200);
    await React.act(async () => {
      rendered.result.current.renameView("view-1", long);
    });
    expect(harness.state().views[0]?.title).toHaveLength(120);

    const calls = harness.commitArtifactViewers.mock.calls.length;
    await React.act(async () => {
      rendered.result.current.renameView("view-1", "   ");
    });
    expect(harness.commitArtifactViewers.mock.calls.length).toBe(calls);
  });

  it("duplicates a view under a copy title and opens it", async () => {
    const saved = savedOf(outputView("x"), "My view", "view-1");
    const harness = makeHarness([saved]);
    const rendered = await renderViews(harness);

    await React.act(async () => {
      rendered.result.current.duplicateView("view-1");
    });
    expect(harness.commitArtifactViewers).toHaveBeenCalledTimes(1);
    const copy = harness.state().views[1];
    expect(copy?.id).toBe("view-fixed");
    expect(copy?.title).toBe("My view copy");
    expect(harness.clearEmptyReview).toHaveBeenCalledTimes(1);
    expect(harness.openSavedView).toHaveBeenCalledWith(copy);

    // Past the cap, or for an unknown view, nothing is committed.
    const full = Array.from({ length: MAX_SAVED_VIEWS }, (_, index) =>
      savedOf(outputView(`x${index}`), `View ${index}`, `view-${index}`),
    );
    const harnessFull = makeHarness(full);
    const renderedFull = await renderViews(harnessFull);
    await React.act(async () => {
      renderedFull.result.current.duplicateView("view-0");
      renderedFull.result.current.duplicateView("view-missing");
    });
    expect(harnessFull.commitArtifactViewers).not.toHaveBeenCalled();
  });

  it("dismisses the Stage only when the active view is deleted", async () => {
    const active = savedOf(outputView("x"), "Active", "view-active");
    const other = savedOf(outputView("y"), "Other", "view-other");
    const view = outputView("view-active");
    const harness = makeHarness([active, other], view);
    const rendered = await renderViews(harness, { stageView: view });

    await React.act(async () => {
      rendered.result.current.deleteView("view-other");
    });
    expect(harness.state().views.map((item) => item.id)).toEqual([
      "view-active",
    ]);
    expect(harness.dismissStage).not.toHaveBeenCalled();

    await React.act(async () => {
      rendered.result.current.deleteView("view-active");
    });
    expect(harness.state().views).toEqual([]);
    expect(harness.dismissStage).toHaveBeenCalledTimes(1);

    // A refused commit dismisses nothing.
    const harnessRefused = makeHarness([active], view);
    harnessRefused.setCommitted(false);
    const renderedRefused = await renderViews(harnessRefused, {
      stageView: view,
    });
    await React.act(async () => {
      renderedRefused.result.current.deleteView("view-active");
    });
    expect(harnessRefused.dismissStage).not.toHaveBeenCalled();
  });

  it("guards a blank view and opens the chooser when the guard proceeds", async () => {
    const harness = makeHarness([], outputView("view-1"));
    const rendered = await renderViews(harness, {
      stageView: outputView("view-1"),
      decisionQueueNodeId: "dq-1",
    });

    await React.act(async () => {
      rendered.result.current.newBlankView();
    });
    expect(harness.guardDecisions).toHaveBeenCalledTimes(1);
    expect(harness.openSingle).not.toHaveBeenCalled();
    const proceed = harness.guardDecisions.mock.calls[0]?.[0] as () => void;
    await React.act(async () => {
      proceed();
    });
    expect(harness.clearEmptyReview).toHaveBeenCalledTimes(1);
    expect(harness.openSingle).toHaveBeenCalledWith({ kind: "chooser" });
  });

  it("runs a blank view straight away when no guard is given", async () => {
    const harness = makeHarness([], outputView("adhoc-1"));
    const props = harness.props({
      stageView: outputView("adhoc-1"),
      guardDecisions: undefined,
    });
    const rendered = await renderHook(
      (input: UseSavedViewsInput) => useSavedViews(input),
      props,
    );
    await React.act(async () => {
      rendered.result.current.newBlankView();
    });
    expect(harness.clearEmptyReview).toHaveBeenCalledTimes(1);
    expect(harness.openSingle).toHaveBeenCalledWith({ kind: "chooser" });
  });

  it("emits typed leave intents through requestLeave and checks effective decision queue", async () => {
    const requestLeave = vi.fn();
    const multiQueueView: SavedPresentationView = {
      id: "view-multi",
      title: "Two queues",
      root: {
        kind: "split",
        id: "split-1",
        axis: "row",
        ratio: 0.5,
        first: { kind: "leaf", pane_id: "p1" },
        second: { kind: "leaf", pane_id: "p2" },
      },
      panes: [
        {
          id: "p1",
          source: { kind: "decision-queue", node_id: "dq-other" },
          sync_mode: "off",
        },
        {
          id: "p2",
          source: { kind: "decision-queue", node_id: "dq-active" },
          sync_mode: "off",
        },
      ],
      coordinator_kind: "decision-queue",
      coordinator_node_id: "dq-other",
    };
    const active: SavedPresentationView = {
      id: "view-active",
      title: "Active",
      root: { kind: "leaf", pane_id: "p1" },
      panes: [
        {
          id: "p1",
          source: { kind: "decision-queue", node_id: "dq-active" },
          sync_mode: "off",
        },
      ],
      coordinator_kind: "decision-queue",
      coordinator_node_id: "dq-active",
    };
    const view = outputView("view-active");
    const harness = makeHarness([active, multiQueueView], view);
    const rendered = await renderViews(harness, {
      stageView: view,
      decisionQueueNodeId: "dq-active",
      requestLeave,
    });

    await React.act(async () => {
      rendered.result.current.selectSavedView("view-multi");
      rendered.result.current.resetActiveView();
      rendered.result.current.duplicateView("view-multi");
      rendered.result.current.deleteView("view-active");
      rendered.result.current.newBlankView();
    });

    // Multi-queue view coordinates dq-other, so it does NOT keep dq-active.
    expect(requestLeave.mock.calls.map((call) => call[0])).toEqual([
      {
        kind: "openSavedView",
        viewId: "view-multi",
        keepsDecisionQueue: false,
      },
      {
        kind: "resetSavedView",
        viewId: "view-active",
        keepsDecisionQueue: true,
      },
      {
        kind: "duplicateSavedView",
        viewId: "view-multi",
        keepsDecisionQueue: false,
      },
      { kind: "deleteSavedView", viewId: "view-active", isActive: true },
      { kind: "openBlankView" },
    ]);
  });
});
