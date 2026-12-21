// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { ArtifactViewerBinding } from "../../artifacts/artifact-interactions";
import { useSelectionLinks } from "../../artifacts/selection-links/useSelectionLinks";
import { useStageLineageLinks } from "../../artifacts/selection-links/useStageLineageLinks";
import {
  CanvasLabProvider,
  useCanvasLab,
} from "../../cell-canvas/CanvasLabProvider";
import type { PresencePerson } from "../../collaboration/presence-people";
import { ProjectRoomPresenceStore } from "../../collaboration/presence-store";
import { usePresenceFollow } from "../presence/usePresenceFollow";
import type { FreshnessPane } from "../run/run-freshness-model";
import {
  createStageChromeStore,
  selectFreshnessPanes,
  selectProjectBarChrome,
  selectReviewEditing,
  selectStageOpen,
  selectStagePresence,
  selectUnsavedDecisionCount,
  type StageChromeActions,
  type StageChromePublishInput,
  type StageChromeStore,
} from "./stage-chrome-store";
import {
  useStageSeed,
  useStageChromeSelector,
  useStageChromeStore,
} from "./useStageChromeStore";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SearchParamsContext = React.createContext<URLSearchParams>(
  new URLSearchParams(),
);

vi.mock("next/navigation", () => ({
  useSearchParams: () => React.useContext(SearchParamsContext),
}));

const mountedRoots = new Map<Root, HTMLElement>();

afterEach(async () => {
  for (const [root, container] of mountedRoots) {
    await React.act(async () => root.unmount());
    container.remove();
  }
  mountedRoots.clear();
});

function mount(element: React.ReactElement): {
  container: HTMLElement;
  rerender: (next: React.ReactElement) => Promise<void>;
} {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.set(root, container);
  void React.act(() => {
    root.render(element);
  });
  return {
    container,
    rerender: async (next) => {
      await React.act(async () => {
        root.render(next);
      });
    },
  };
}

function basePublishInput(
  overrides: Partial<StageChromePublishInput> = {},
): StageChromePublishInput {
  return {
    stageOpen: false,
    reviewEditing: false,
    unsavedDecisionCount: 0,
    activeSavedViewId: null,
    activeViewDirty: false,
    canEditViews: false,
    canSaveCurrent: false,
    suggestedSaveTitle: "",
    freshnessPanes: [],
    presencePeople: [],
    presenceFollowing: null,
    observationFollowing: false,
    observationLocal: false,
    ...overrides,
  };
}

function makePerson(id: string, name: string): PresencePerson {
  return {
    key: `person:${id}`,
    sessionId: id,
    kind: "person",
    name,
    color: "#3b82f6",
    own: false,
    graphId: "g1",
    activity: null,
    focusNodeIds: [],
    hasCursor: false,
    viewSession: null,
  };
}

function makeHandlers(
  overrides: Partial<StageChromeActions> = {},
): StageChromeActions {
  return {
    requestLeave: vi.fn(),
    openStageDefault: vi.fn(),
    openReviewAt: vi.fn(),
    openDecisionQueue: vi.fn(),
    openOutputInStage: vi.fn(),
    openOutputToEditInReview: () => true,
    openInStage: vi.fn(),
    leaveReview: vi.fn(),
    closeReview: vi.fn(),
    selectSavedView: vi.fn(),
    saveNewView: vi.fn(),
    updateActiveView: vi.fn(),
    resetActiveView: vi.fn(),
    renameView: vi.fn(),
    duplicateView: vi.fn(),
    deleteView: vi.fn(),
    newBlankView: vi.fn(),
    clearInspection: vi.fn(),
    followPresence: vi.fn(),
    jumpToPresence: vi.fn(),
    stopPresence: vi.fn(),
    ...overrides,
  };
}

describe("createStageChromeStore (pure)", () => {
  it("seeds stageOpen synchronously from initialStageOpen", () => {
    const closed = createStageChromeStore(false);
    expect(selectStageOpen(closed.getSnapshot())).toBe(false);

    const open = createStageChromeStore(true);
    expect(selectStageOpen(open.getSnapshot())).toBe(true);
    expect(selectProjectBarChrome(open.getSnapshot()).stageOpen).toBe(true);
  });

  it("suppresses notifications when published data is structurally unchanged", () => {
    const store = createStageChromeStore(false);
    const listener = vi.fn();
    store.subscribe(listener);

    store.publish(basePublishInput());
    expect(listener).toHaveBeenCalledTimes(0);

    const panesA: readonly FreshnessPane[] = [
      { nodeId: "n1", title: "Extract" },
      { nodeId: "n2", title: "Clean" },
    ];
    store.publish(
      basePublishInput({ stageOpen: true, freshnessPanes: panesA }),
    );
    expect(listener).toHaveBeenCalledTimes(1);
    const firstPanesRef = selectFreshnessPanes(store.getSnapshot());

    store.publish(
      basePublishInput({
        stageOpen: true,
        freshnessPanes: [
          { nodeId: "n1", title: "Extract" },
          { nodeId: "n2", title: "Clean" },
        ],
      }),
    );
    expect(listener).toHaveBeenCalledTimes(1);
    expect(selectFreshnessPanes(store.getSnapshot())).toBe(firstPanesRef);
  });

  it("keeps presence callbacks and projectBar reference stable across unrelated updates", () => {
    const store = createStageChromeStore(true);
    const alice = makePerson("s1", "Alice");
    const people = [alice];
    store.publish(
      basePublishInput({
        stageOpen: true,
        presencePeople: people,
        presenceFollowing: alice,
      }),
    );

    const initialPresence = selectStagePresence(store.getSnapshot());
    const initialProjectBar = selectProjectBarChrome(store.getSnapshot());

    store.publish(
      basePublishInput({
        stageOpen: true,
        reviewEditing: true,
        presencePeople: people,
        presenceFollowing: alice,
      }),
    );
    expect(selectReviewEditing(store.getSnapshot())).toBe(true);
    expect(selectProjectBarChrome(store.getSnapshot())).toBe(initialProjectBar);
    expect(selectStagePresence(store.getSnapshot())).toBe(initialPresence);

    const nextPeople = [alice, makePerson("s2", "Bob")];
    store.publish(
      basePublishInput({
        stageOpen: true,
        reviewEditing: true,
        presencePeople: nextPeople,
        presenceFollowing: alice,
      }),
    );
    const updatedPresence = selectStagePresence(store.getSnapshot());
    expect(updatedPresence).not.toBe(initialPresence);
    expect(updatedPresence.follow).toBe(initialPresence.follow);
    expect(updatedPresence.jumpTo).toBe(initialPresence.jumpTo);
    expect(updatedPresence.stop).toBe(initialPresence.stop);
  });

  it("delegates stable actions proxy and restores no-op handlers via identity-checked disposer", () => {
    const store = createStageChromeStore(false);
    const actionsRef = store.actions;

    store.actions.openOutputInStage("n1", { port: "out" });
    expect(store.actions.openOutputToEditInReview("n1", "out", 0)).toBe(false);

    const preview = vi.fn();
    const firstLeave = vi.fn();
    const firstFollow = vi.fn();
    const firstClear = vi.fn();
    const disposeFirst = store.registerActions(
      makeHandlers({
        leaveReview: firstLeave,
        openOutputInStage: preview,
        clearInspection: firstClear,
        followPresence: firstFollow,
      }),
    );

    expect(store.actions).toBe(actionsRef);
    store.actions.leaveReview();
    store.actions.clearInspection();
    const alice = makePerson("s1", "Alice");
    selectStagePresence(store.getSnapshot()).follow(alice);
    expect(firstLeave).toHaveBeenCalledTimes(1);
    expect(firstClear).toHaveBeenCalledTimes(1);
    expect(firstFollow).toHaveBeenCalledWith(alice);
    store.actions.openOutputInStage("n1", { port: "out" });
    expect(preview).toHaveBeenCalledExactlyOnceWith("n1", { port: "out" });

    // Superseding registration: disposing the stale one must NOT clear the active one
    const secondLeave = vi.fn();
    const disposeSecond = store.registerActions(
      makeHandlers({ leaveReview: secondLeave }),
    );
    disposeFirst();
    store.actions.leaveReview();
    expect(secondLeave).toHaveBeenCalledTimes(1);

    // Disposing the active registration restores safe no-op handlers
    disposeSecond();
    store.actions.leaveReview();
    expect(secondLeave).toHaveBeenCalledTimes(1);
    store.actions.openOutputInStage("n1", { port: "out" });
    expect(preview).toHaveBeenCalledTimes(1);
  });
});

describe("useStageChromeStore & real render isolation", () => {
  it("seeds stageOpen from ?review= and keeps valid ?view=view-a closed until saved views resolve", () => {
    const observedReview: boolean[] = [];
    const observedSavedView: boolean[] = [];

    function Probe({ sink }: { sink: boolean[] }) {
      const { initialStageOpen } = useStageSeed();
      const store = useStageChromeStore(initialStageOpen);
      const stageOpen = useStageChromeSelector(store, selectStageOpen);
      sink.push(stageOpen);
      return <span data-open={String(stageOpen)} />;
    }

    mount(
      <SearchParamsContext.Provider
        value={new URLSearchParams("review=1&output=step-1:out")}
      >
        <Probe sink={observedReview} />
      </SearchParamsContext.Provider>,
    );
    expect(observedReview).toEqual([true]);

    mount(
      <SearchParamsContext.Provider value={new URLSearchParams("view=view-a")}>
        <Probe sink={observedSavedView} />
      </SearchParamsContext.Provider>,
    );
    expect(observedSavedView).toEqual([false]);
  });

  it("does not rerender React.memo WorkbenchBody when Next searchParams churn (?item=0 -> 1 -> 2) under CanvasLabProvider", async () => {
    let bodyRenders = 0;

    const MemoBody = React.memo(function MemoBody({
      initialStageOpen,
    }: {
      initialStageOpen: boolean;
    }) {
      bodyRenders += 1;
      useCanvasLab();
      const store = useStageChromeStore(initialStageOpen);
      const open = useStageChromeSelector(store, selectStageOpen);
      return <div data-open={String(open)} />;
    });

    function SeedBoundary() {
      const seed = useStageSeed();
      return <MemoBody {...seed} />;
    }

    const renderWith = (query: string) => (
      <SearchParamsContext.Provider value={new URLSearchParams(query)}>
        <CanvasLabProvider operator={false}>
          <SeedBoundary />
        </CanvasLabProvider>
      </SearchParamsContext.Provider>
    );

    const { rerender } = mount(renderWith("review=1&output=step-1:out&item=0"));
    expect(bodyRenders).toBe(1);

    await rerender(renderWith("review=1&output=step-1:out&item=1"));
    await rerender(renderWith("review=1&output=step-1:out&item=2"));
    expect(bodyRenders).toBe(1);
    await rerender(renderWith("graph=g1&view=view-a&mode=use"));
    expect(bodyRenders).toBe(2);
    await rerender(renderWith("graph=g1&view=view-a&mode=use&item=2"));
    expect(bodyRenders).toBe(2);
    await rerender(renderWith("graph=g2&view=view-a&mode=use"));
    expect(bodyRenders).toBe(3);
    await rerender(renderWith("graph=g2&view=view-a"));
    expect(bodyRenders).toBe(4);
  });

  it("keeps unbound Stage table row brushing Stage-local without dispatching into parent useSelectionLinks", async () => {
    let parentRenders = 0;
    const bindings: readonly ArtifactViewerBinding[] = [
      {
        id: "b1",
        sourceViewerId: "card-bound-src",
        targetViewerId: "card-bound-dst",
        mappings: [{ sourceField: "id", targetField: "id" }],
        effects: ["highlight"],
        emptySelection: "show_all",
      },
    ];
    const cards = [
      {
        id: "card-unbound",
        title: "Unbound table",
        capability: { source: true, effects: ["highlight" as const] },
      },
      {
        id: "card-bound-src",
        title: "Bound source",
        capability: { source: true, effects: ["highlight" as const] },
      },
      {
        id: "card-bound-dst",
        title: "Bound target",
        capability: { source: true, effects: ["highlight" as const] },
      },
    ];

    let selectUnboundRow!: (row: number) => void;
    let selectBoundRow!: (row: number) => void;
    let targetIncomingCount = 0;

    function StageChild({
      selectionInteractionForCard,
      boundCardIds,
    }: {
      selectionInteractionForCard: ReturnType<
        typeof useSelectionLinks
      >["context"]["interactionFor"];
      boundCardIds: ReadonlySet<string>;
    }) {
      const openPanes = React.useMemo(
        () => [
          { paneId: "p-unbound", artifactId: "art-unbound" },
          { paneId: "p-bound", artifactId: "art-bound" },
        ],
        [],
      );
      const graphArtifactIds = React.useMemo(
        () => ["art-unbound", "art-bound"],
        [],
      );
      const lineage = useStageLineageLinks({
        workspaceId: "w1",
        openPanes,
        graphArtifactIds,
      });

      const unboundInteraction = lineage.mergeInteraction(
        "p-unbound",
        "art-unbound",
        boundCardIds.has("card-unbound")
          ? selectionInteractionForCard("card-unbound")
          : undefined,
      );
      const boundInteraction = lineage.mergeInteraction(
        "p-bound",
        "art-bound",
        boundCardIds.has("card-bound-src")
          ? selectionInteractionForCard("card-bound-src")
          : undefined,
      );

      selectUnboundRow = (row) => {
        unboundInteraction?.onSelectionChange({
          kind: "key-selection",
          items: [{ values: { id: row }, sourceIndex: row }],
        });
        unboundInteraction?.onLineageSelectionChange?.({
          artifactId: "art-unbound",
          items: [{ kind: "row", index: row }],
        });
      };
      selectBoundRow = (row) => {
        boundInteraction?.onSelectionChange({
          kind: "key-selection",
          items: [{ values: { id: row }, sourceIndex: row }],
        });
      };

      return (
        <span
          data-active-source={lineage.activeSourcePaneId ?? ""}
          data-selected={unboundInteraction?.selection.items.length ?? 0}
        />
      );
    }

    const boundCardIds = new Set(
      bindings.flatMap((b) => [b.sourceViewerId, b.targetViewerId]),
    );
    const noop = () => {};

    function Parent() {
      parentRenders += 1;
      const selectionLinks = useSelectionLinks({
        cards,
        bindings,
        editable: true,
        saveBinding: noop,
        removeBinding: noop,
        onActivityChange: noop,
      });
      targetIncomingCount =
        selectionLinks.context.interactionFor("card-bound-dst")?.incoming
          .length ?? 0;
      return (
        <StageChild
          selectionInteractionForCard={selectionLinks.context.interactionFor}
          boundCardIds={boundCardIds}
        />
      );
    }

    mount(<Parent />);
    const baselineParentRenders = parentRenders;

    // 3 successive row selections on the unbound card must NOT re-render Parent
    await React.act(async () => selectUnboundRow(0));
    await React.act(async () => selectUnboundRow(1));
    await React.act(async () => selectUnboundRow(2));
    expect(parentRenders).toBe(baselineParentRenders);

    // Bound card row selection MUST still propagate manual links to Parent
    await React.act(async () => selectBoundRow(0));
    expect(parentRenders).toBeGreaterThan(baselineParentRenders);
    expect(targetIncomingCount).toBe(1);
  });

  it("isolates WorkbenchBody from real ProjectRoomPresenceStore updates and renders chrome subscribers once (not twice)", async () => {
    const presenceStore = new ProjectRoomPresenceStore();
    const chromeStore = createStageChromeStore(false);
    const canvasRef = React.createRef<HTMLElement>();
    const openGraph = vi.fn();

    let bodyRenders = 0;
    let projectBarRenders = 0;
    let presenceCornerRenders = 0;

    function StagePresenceOwner() {
      const canvasPresence = usePresenceFollow({
        store: presenceStore,
        openGraphId: "g1",
        camera: null,
        canvasRef,
        cards: [],
        openGraph,
        visible: true,
      });

      React.useLayoutEffect(() => {
        const dispose = chromeStore.registerActions(
          makeHandlers({
            followPresence: canvasPresence.follow,
            jumpToPresence: canvasPresence.jumpTo,
            stopPresence: canvasPresence.stop,
          }),
        );
        chromeStore.publish(
          basePublishInput({
            presencePeople: canvasPresence.people,
            presenceFollowing: canvasPresence.following,
          }),
        );
        return dispose;
      });

      return null;
    }

    const BodySubscriber = React.memo(function BodySubscriber() {
      bodyRenders += 1;
      const open = useStageChromeSelector(chromeStore, selectStageOpen);
      const editing = useStageChromeSelector(chromeStore, selectReviewEditing);
      return (
        <div data-open={String(open)} data-editing={String(editing)}>
          <ProjectBarSubscriber />
          <PresenceCornerSubscriber />
          <StagePresenceOwner />
        </div>
      );
    });

    const ProjectBarSubscriber = React.memo(function ProjectBarSubscriber() {
      projectBarRenders += 1;
      const bar = useStageChromeSelector(chromeStore, selectProjectBarChrome);
      return <div data-bar-people={bar.presence.people.length} />;
    });

    const PresenceCornerSubscriber = React.memo(
      function PresenceCornerSubscriber() {
        presenceCornerRenders += 1;
        const presence = useStageChromeSelector(
          chromeStore,
          selectStagePresence,
        );
        return <div data-corner-people={presence.people.length} />;
      },
    );

    mount(<BodySubscriber />);
    const baseline = {
      body: bodyRenders,
      bar: projectBarRenders,
      corner: presenceCornerRenders,
    };

    // Peer joins and changes activity / view_session revision
    await React.act(async () => {
      presenceStore.replaceParticipants(
        [
          {
            project_room_session_id: "peer-1",
            actor: {
              actor_id: "user-2",
              display_name: "Alice",
              color: "#3b82f6",
            },
            source: "browser",
            graph_id: "g1",
            presence_sequence: 1,
            cursor: null,
            selected_node_ids: [],
            selected_edge_ids: [],
            activity: "editing_node",
            activity_target_ids: ["n1"],
            transient_node_positions: [],
            view_session: {
              session_id: "vs-1",
              view_id: "view-a",
              pane_id: "p0",
              revision: 1,
            },
          },
        ],
        "self-session",
      );
    });

    expect(bodyRenders).toBe(baseline.body);
    expect(projectBarRenders).toBe(baseline.bar + 1);
    expect(presenceCornerRenders).toBe(baseline.corner + 1);
    expect(selectStagePresence(chromeStore.getSnapshot()).people).toHaveLength(
      1,
    );

    // View session revision ticks -> still 0 body renders and +1 (not +2) per chrome subscriber
    await React.act(async () => {
      presenceStore.replaceParticipants(
        [
          {
            project_room_session_id: "peer-1",
            actor: {
              actor_id: "user-2",
              display_name: "Alice",
              color: "#3b82f6",
            },
            source: "browser",
            graph_id: "g1",
            presence_sequence: 2,
            cursor: null,
            selected_node_ids: [],
            selected_edge_ids: [],
            activity: "editing_node",
            activity_target_ids: ["n1"],
            transient_node_positions: [],
            view_session: {
              session_id: "vs-1",
              view_id: "view-a",
              pane_id: "p0",
              revision: 2,
            },
          },
        ],
        "self-session",
      );
    });

    expect(bodyRenders).toBe(baseline.body);
    expect(projectBarRenders).toBe(baseline.bar + 2);
    expect(presenceCornerRenders).toBe(baseline.corner + 2);
  });

  it("isolates WorkbenchBody, ProjectBar, and PresenceCorner from Stage-internal churn", async () => {
    const store = createStageChromeStore(true);
    let bodyRenders = 0;
    let projectBarRenders = 0;
    let presenceRenders = 0;
    let ownerRenders = 0;

    let setStageInternal!: React.Dispatch<
      React.SetStateAction<{
        hoveredFlowPaneId: string | null;
        reviewIndex: number;
        splitRatio: number;
        stageOpen: boolean;
        reviewEditing: boolean;
        unsavedDecisionCount: number;
        activeViewDirty: boolean;
        presencePeople: readonly PresencePerson[];
      }>
    >;

    function StageOwnerStub({ chrome }: { chrome: StageChromeStore }) {
      ownerRenders += 1;
      const [state, setState] = React.useState({
        hoveredFlowPaneId: null as string | null,
        reviewIndex: 0,
        splitRatio: 0.5,
        stageOpen: true,
        reviewEditing: false,
        unsavedDecisionCount: 0,
        activeViewDirty: false,
        presencePeople: [] as readonly PresencePerson[],
      });
      setStageInternal = setState;

      React.useLayoutEffect(() => {
        chrome.publish(
          basePublishInput({
            stageOpen: state.stageOpen,
            reviewEditing: state.reviewEditing,
            unsavedDecisionCount: state.unsavedDecisionCount,
            activeViewDirty: state.activeViewDirty,
            freshnessPanes: [{ nodeId: "n1", title: "Step 1" }],
            presencePeople: state.presencePeople,
          }),
        );
      });

      return (
        <div
          data-hovered={state.hoveredFlowPaneId ?? ""}
          data-index={state.reviewIndex}
          data-ratio={state.splitRatio}
        />
      );
    }

    const WorkbenchBodySubscriber = React.memo(
      function WorkbenchBodySubscriber({
        chrome,
      }: {
        chrome: StageChromeStore;
      }) {
        bodyRenders += 1;
        const stageOpen = useStageChromeSelector(chrome, selectStageOpen);
        const reviewEditing = useStageChromeSelector(
          chrome,
          selectReviewEditing,
        );
        return (
          <div
            data-body-open={String(stageOpen)}
            data-body-editing={String(reviewEditing)}
          />
        );
      },
    );

    const ProjectBarSubscriber = React.memo(function ProjectBarSubscriber({
      chrome,
    }: {
      chrome: StageChromeStore;
    }) {
      projectBarRenders += 1;
      const bar = useStageChromeSelector(chrome, selectProjectBarChrome);
      return (
        <div
          data-bar-unsaved={bar.unsavedDecisionCount}
          data-bar-dirty={String(bar.activeViewDirty)}
        />
      );
    });

    const PresenceCornerSubscriber = React.memo(
      function PresenceCornerSubscriber({
        chrome,
      }: {
        chrome: StageChromeStore;
      }) {
        presenceRenders += 1;
        const presence = useStageChromeSelector(chrome, selectStagePresence);
        return <div data-presence-count={presence.people.length} />;
      },
    );

    mount(
      <>
        <WorkbenchBodySubscriber chrome={store} />
        <ProjectBarSubscriber chrome={store} />
        <PresenceCornerSubscriber chrome={store} />
        <StageOwnerStub chrome={store} />
      </>,
    );

    const baseline = {
      owner: ownerRenders,
      body: bodyRenders,
      bar: projectBarRenders,
      presence: presenceRenders,
    };

    await React.act(async () => {
      setStageInternal((s) => ({ ...s, hoveredFlowPaneId: "p1" }));
    });
    await React.act(async () => {
      setStageInternal((s) => ({ ...s, reviewIndex: 14 }));
    });
    await React.act(async () => {
      setStageInternal((s) => ({ ...s, splitRatio: 0.62 }));
    });
    expect(ownerRenders).toBe(baseline.owner + 3);
    expect(bodyRenders).toBe(baseline.body);
    expect(projectBarRenders).toBe(baseline.bar);
    expect(presenceRenders).toBe(baseline.presence);

    await React.act(async () => {
      setStageInternal((s) => ({
        ...s,
        unsavedDecisionCount: 3,
        activeViewDirty: true,
      }));
    });
    expect(selectUnsavedDecisionCount(store.getSnapshot())).toBe(3);
    expect(bodyRenders).toBe(baseline.body);
    expect(projectBarRenders).toBe(baseline.bar + 1);
    expect(presenceRenders).toBe(baseline.presence);

    await React.act(async () => {
      setStageInternal((s) => ({ ...s, reviewEditing: true }));
    });
    expect(bodyRenders).toBe(baseline.body + 1);
    expect(projectBarRenders).toBe(baseline.bar + 1);
    expect(presenceRenders).toBe(baseline.presence);

    const alice = makePerson("s1", "Alice");
    await React.act(async () => {
      setStageInternal((s) => ({ ...s, presencePeople: [alice] }));
    });
    expect(bodyRenders).toBe(baseline.body + 1);
    expect(projectBarRenders).toBe(baseline.bar + 2);
    expect(presenceRenders).toBe(baseline.presence + 1);

    await React.act(async () => {
      setStageInternal((s) => ({ ...s, stageOpen: false }));
    });
    expect(bodyRenders).toBe(baseline.body + 2);
    expect(projectBarRenders).toBe(baseline.bar + 3);
    expect(presenceRenders).toBe(baseline.presence + 1);
  });
});
