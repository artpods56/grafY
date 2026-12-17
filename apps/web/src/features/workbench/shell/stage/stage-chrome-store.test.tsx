// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { PresencePerson } from "../../collaboration/presence-people";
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
  useStageChromeSelector,
  useStageChromeStore,
} from "./useStageChromeStore";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let mockSearchParams = new URLSearchParams();
vi.mock("next/navigation", () => ({
  useSearchParams: () => mockSearchParams,
}));

const mountedRoots = new Map<Root, HTMLElement>();

afterEach(async () => {
  mockSearchParams = new URLSearchParams();
  for (const [root, container] of mountedRoots) {
    await React.act(async () => root.unmount());
    container.remove();
  }
  mountedRoots.clear();
});

function mount(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.set(root, container);
  void React.act(() => {
    root.render(element);
  });
  return container;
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

    // Matching initial snapshot (fresh empty arrays for freshnessPanes & people)
    store.publish(basePublishInput());
    expect(listener).toHaveBeenCalledTimes(0);

    // Publish non-empty panes, then republish a fresh array with identical entries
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

    // Flipping reviewEditing must NOT replace projectBar or presence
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

    // Changing presencePeople replaces presence but keeps follow/jumpTo/stop stable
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

  it("delegates stable actions proxy to the latest registered handlers", () => {
    const store = createStageChromeStore(false);
    const actionsRef = store.actions;

    // Before registration, actions safely no-op / return false
    expect(store.actions.openOutputInReview("n1", { port: "out" })).toBe(false);
    expect(store.actions.openOutputToEditInReview("n1", "out", 0)).toBe(false);

    const firstLeave = vi.fn();
    const firstFollow = vi.fn();
    const firstClear = vi.fn();
    const makeHandlers = (
      overrides: Partial<StageChromeActions>,
    ): StageChromeActions => ({
      requestLeave: vi.fn(),
      openStageDefault: vi.fn(),
      openReviewAt: vi.fn(),
      openDecisionQueue: vi.fn(),
      openOutputInReview: () => true,
      openOutputToEditInReview: () => true,
      openInStage: vi.fn(),
      leaveReview: firstLeave,
      closeReview: vi.fn(),
      selectSavedView: vi.fn(),
      saveNewView: vi.fn(),
      updateActiveView: vi.fn(),
      resetActiveView: vi.fn(),
      renameView: vi.fn(),
      duplicateView: vi.fn(),
      deleteView: vi.fn(),
      newBlankView: vi.fn(),
      clearInspection: firstClear,
      followPresence: firstFollow,
      jumpToPresence: vi.fn(),
      stopPresence: vi.fn(),
      ...overrides,
    });

    store.registerActions(makeHandlers({}));
    expect(store.actions).toBe(actionsRef);
    store.actions.leaveReview();
    store.actions.clearInspection();
    const alice = makePerson("s1", "Alice");
    selectStagePresence(store.getSnapshot()).follow(alice);
    expect(firstLeave).toHaveBeenCalledTimes(1);
    expect(firstClear).toHaveBeenCalledTimes(1);
    expect(firstFollow).toHaveBeenCalledWith(alice);
    expect(store.actions.openOutputInReview("n1", { port: "out" })).toBe(true);

    // Re-registering swaps targets without changing actions or presence callback identity
    const secondLeave = vi.fn();
    store.registerActions(makeHandlers({ leaveReview: secondLeave }));
    expect(store.actions).toBe(actionsRef);
    store.actions.leaveReview();
    expect(firstLeave).toHaveBeenCalledTimes(1);
    expect(secondLeave).toHaveBeenCalledTimes(1);
  });
});

describe("useStageChromeStore & render isolation", () => {
  it("seeds stageOpen from deep-linked Stage URLs without flashing canvas", () => {
    mockSearchParams = new URLSearchParams("review=1&output=step-1:out");
    const observedFirstPaint: boolean[] = [];

    function Probe() {
      const store = useStageChromeStore();
      const stageOpen = useStageChromeSelector(store, selectStageOpen);
      observedFirstPaint.push(stageOpen);
      return <span data-open={String(stageOpen)} />;
    }

    mount(<Probe />);
    expect(observedFirstPaint).toEqual([true]);
  });

  it("keeps ?view= closed on initial render until saved views resolve", () => {
    mockSearchParams = new URLSearchParams("view=v-1");
    const observedFirstPaint: boolean[] = [];

    function Probe() {
      const store = useStageChromeStore();
      const stageOpen = useStageChromeSelector(store, selectStageOpen);
      observedFirstPaint.push(stageOpen);
      return <span data-open={String(stageOpen)} />;
    }

    mount(<Probe />);
    expect(observedFirstPaint).toEqual([false]);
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

    // 1. Flow hover, Sequence Review paging, split resize: ONLY StageOwnerStub rerenders.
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

    // 2. Unsaved decision count & activeViewDirty: ONLY ProjectBar updates (0 body/presence rerenders).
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

    // 3. Entering correction edit mode: ONLY WorkbenchBody updates (0 bar/presence rerenders).
    await React.act(async () => {
      setStageInternal((s) => ({ ...s, reviewEditing: true }));
    });
    expect(bodyRenders).toBe(baseline.body + 1);
    expect(projectBarRenders).toBe(baseline.bar + 1);
    expect(presenceRenders).toBe(baseline.presence);

    // 4. Peer joins: PresenceCorner & ProjectBar update (0 WorkbenchBody rerenders).
    const alice = makePerson("s1", "Alice");
    await React.act(async () => {
      setStageInternal((s) => ({ ...s, presencePeople: [alice] }));
    });
    expect(bodyRenders).toBe(baseline.body + 1);
    expect(projectBarRenders).toBe(baseline.bar + 2);
    expect(presenceRenders).toBe(baseline.presence + 1);

    // 5. Closing Stage: WorkbenchBody & ProjectBar update (0 PresenceCorner rerenders).
    await React.act(async () => {
      setStageInternal((s) => ({ ...s, stageOpen: false }));
    });
    expect(bodyRenders).toBe(baseline.body + 2);
    expect(projectBarRenders).toBe(baseline.bar + 3);
    expect(presenceRenders).toBe(baseline.presence + 1);
  });
});
