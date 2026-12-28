// @vitest-environment jsdom

import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProjectRoomPresenceStore } from "../../collaboration";
import type { PresenceParticipant } from "../../collaboration";
import { renderHook } from "../../test/renderHook";
import { button, cleanup, click, render } from "../dialogs/test-render";
import { runButtonModel, type RunButtonInput } from "../run/run-button-model";
import {
  createStageChromeStore,
  type StageChromePublishInput,
} from "../stage/stage-chrome-store";
import { WorkbenchProjectBar } from "../WorkbenchChrome";
import { ProjectBar, type ProjectBarProps } from "./ProjectBar";
import { syncStatus } from "./sync-status-model";
import { useGraphMenu, type GraphMenuModel } from "./use-graph-menu";
import { ViewBar } from "./ViewBar";

afterEach(cleanup);

const WORKSPACE = {
  id: "w1",
  slug: "personal",
  name: "Personal",
  kind: "personal" as const,
};

function mount(overrides: Partial<ProjectBarProps> = {}) {
  const props: ProjectBarProps = {
    homeHref: "/workspaces/personal/projects",
    crumb: {
      workspace: WORKSPACE,
      workspaces: [WORKSPACE],
      recent: [],
      projectsHref: (slug) => `/workspaces/${slug}/projects`,
      onOpenTeams: () => {},
    },
    projectName: "Untitled project",
    canRename: true,
    onRename: vi.fn(),
    onCopyLink: null,
    onExport: null,
    graphMenu: null,
    sync: syncStatus({
      draft: true,
      saving: false,
      viewer: false,
      roomStatus: "idle",
      pendingCount: 0,
      hasPending: false,
      unsavedDecisions: 0,
    }),
    presenceStore: null,
    onNavigate: vi.fn(),
    ...overrides,
  };
  render(<ProjectBar {...props} />);
  return props;
}

function nameButton(name: string): HTMLButtonElement {
  const found = Array.from(document.querySelectorAll("button")).find(
    (candidate) => candidate.textContent === name,
  );
  if (!found) throw new Error(`No name button "${name}"`);
  return found;
}

async function graphMenu(activeName: string | null) {
  const hook = await renderHook(useGraphMenu, {
    graphs: [],
    nodes: [],
    activeName,
    openGraphId: null,
    canEdit: true,
    canSwitch: true,
    selectedCall: null,
    callTrail: [],
    addGraph: vi.fn(),
    renameGraph: vi.fn(),
    duplicateGraph: vi.fn(),
    removeGraph: vi.fn(),
    openGraph: vi.fn(),
    openCall: vi.fn(),
    backFromCall: vi.fn(),
  });
  return hook.result.current;
}

describe("ProjectBar", () => {
  it("stops the desktop breadcrumb at Project and lets the ViewBar pill own Canvas and Views", async () => {
    const menu = await graphMenu("Invoices");
    mount({
      graphMenu: menu,
      modeSwitch: (
        <ViewBar
          graphMenu={menu}
          projectViews={[
            {
              viewId: "v1",
              title: "Review totals",
            },
          ]}
          openInUse={false}
          savedViews={[]}
          activeSavedViewId={null}
          stageOpen={false}
          activeViewDirty={false}
          canEdit
          canSaveCurrent
          suggestedSaveTitle="Review totals"
          onOpenProjectView={vi.fn()}
          onCopyUseLink={vi.fn()}
          onSelectCanvas={vi.fn()}
          onSelectAdHocView={vi.fn()}
          onSelectSavedView={vi.fn()}
          onSaveNewView={vi.fn()}
          onUpdateActiveView={vi.fn()}
          onResetActiveView={vi.fn()}
          onRenameView={vi.fn()}
          onDuplicateView={vi.fn()}
          onDeleteView={vi.fn()}
          onNewBlankView={vi.fn()}
        />
      ),
    });
    expect(
      document.querySelector("header")?.textContent?.match(/Canvas/g),
    ).toHaveLength(1);
    expect(document.querySelector("[data-project-context]")).toBeNull();
    expect(document.querySelector("header")?.textContent).not.toContain(
      "Invoices",
    );
    expect(document.querySelector('[data-view-tab="v1"]')?.textContent).toBe(
      "Review totals",
    );
  });

  it("shows the active view title on compact while leaving the desktop breadcrumb at Project", async () => {
    const menu = await graphMenu("Invoices");
    mount({
      graphMenu: menu,
      activeViewTitle: "Review totals",
    });
    expect(document.querySelector("[data-project-context]")).toBeNull();
    cleanup();
    mount({ graphMenu: menu, compact: true, activeViewTitle: "Review totals" });
    expect(document.querySelector("[data-project-context]")?.textContent).toBe(
      "Review totals",
    );
    expect(document.querySelector("[data-run-slot]")).toBeNull();
  });

  it.each([
    [["Main"], "Canvas"],
    [["Main", "Report"], "Main"],
  ])(
    "puts the open one of %j on the compact bar as %s",
    async (names, shown) => {
      const graphs = names.map((name) => ({ id: name, name }));
      const menu = {
        ...(await graphMenu(null)),
        graphs,
        openGraph: graphs[0],
      } as unknown as GraphMenuModel;
      mount({ graphMenu: menu, compact: true });
      expect(
        document.querySelector("[data-project-context]")?.textContent,
      ).toBe(shown);
    },
  );

  it("says a draft is not saved yet, in the Sync status", () => {
    mount();
    const status = document.querySelector('[role="status"]');
    expect(status?.getAttribute("aria-label")).toBe("Sync status");
    expect(status?.textContent).toBe("Not saved yet");
  });

  it("draws each crumb with its chevron on the left, no ⋯ in the bar", () => {
    mount();
    const workspace = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Workspace: Personal"]',
    );
    const project = document.querySelector<HTMLButtonElement>(
      'button[aria-label="Project: Untitled project"]',
    );
    expect(workspace?.textContent).toBe("Personal");
    expect(project?.textContent).toBe("Untitled project");
    expect(workspace?.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(project?.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(document.querySelector('[aria-label="Project menu"]')).toBeNull();
  });

  it("explains a denied Trash move independently of editing access", () => {
    mount({
      projectActions: {
        act: vi.fn(),
        actOn: vi.fn(),
        archivedOf: () => false,
        permissions: { canEdit: true, canDuplicate: true, canDelete: false },
        archived: false,
        onVersionHistory: vi.fn(),
      },
    });

    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Project: Untitled project"]',
      )!,
    );
    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Actions for Untitled project"]',
      )!,
    );

    const items = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
    const remove = items.find((item) => item.textContent === "Delete project…");
    expect(remove?.title).toBe("You can’t move this project to Trash.");
    expect(remove?.getAttribute("aria-disabled")).toBe("true");
    expect(
      items
        .find((item) => item.textContent === "Archive")
        ?.getAttribute("aria-disabled"),
    ).not.toBe("true");
  });

  it("acts on another Project from its row's ⋯ without opening it", () => {
    const actOn = vi.fn();
    const props = mount({
      crumb: {
        workspace: WORKSPACE,
        workspaces: [WORKSPACE],
        recent: [{ id: "p2", name: "Land survey", href: "/p2" }],
        projectsHref: (slug) => `/workspaces/${slug}/projects`,
        onOpenTeams: () => {},
      },
      projectActions: {
        act: vi.fn(),
        actOn,
        archivedOf: () => false,
        permissions: { canEdit: true, canDuplicate: true, canDelete: true },
        archived: false,
        onVersionHistory: vi.fn(),
      },
    });
    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Project: Untitled project"]',
      ) as HTMLElement,
    );
    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Actions for Land survey"]',
      ) as HTMLElement,
    );
    const remove = Array.from(
      document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ).find((candidate) => candidate.textContent === "Delete project…");
    click(remove as HTMLElement);
    expect(actOn).toHaveBeenCalledWith("delete", "p2");
    expect(props.onNavigate).not.toHaveBeenCalled();
  });

  it("leaves through the guard from the Y (All projects)", () => {
    const props = mount();
    const home = document.querySelector<HTMLAnchorElement>(
      'a[aria-label="All projects"]',
    );
    expect(home?.getAttribute("href")).toBe("/workspaces/personal/projects");
    click(home as HTMLAnchorElement);
    expect(props.onNavigate).toHaveBeenCalledWith(
      "/workspaces/personal/projects",
    );
  });

  it("draws the compact bar: ‹, the title block over the same Sync status", () => {
    const onOpenProjectSheet = vi.fn();
    const props = mount({
      compact: true,
      projectName: "Parish register 1843",
      onOpenProjectSheet,
    });
    const statuses = document.querySelectorAll('[role="status"]');
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.getAttribute("aria-label")).toBe("Sync status");
    expect(document.body.textContent).toContain("Canvas");
    // No inline rename, project menu or Graph menu on a phone: the sheet has them.
    expect(document.querySelector('[aria-label="Project menu"]')).toBeNull();

    click(nameButton("Parish register 1843"));
    expect(onOpenProjectSheet).toHaveBeenCalledTimes(1);

    const back = document.querySelector<HTMLAnchorElement>(
      'a[aria-label="All projects"]',
    );
    click(back as HTMLAnchorElement);
    expect(props.onNavigate).toHaveBeenCalledWith(
      "/workspaces/personal/projects",
    );
  });

  it("shows up to three people, then +N", () => {
    const store = new ProjectRoomPresenceStore();
    const participant = (n: number, actor = `a${n}`): PresenceParticipant => ({
      project_room_session_id: `s${n}`,
      actor: { actor_id: actor, display_name: `Person ${n}`, color: "#123456" },
      presence_sequence: 1,
      cursor: null,
      selected_node_ids: [],
      selected_edge_ids: [],
      activity: null,
      activity_target_ids: [],
      transient_node_positions: [],
    });
    store.replaceParticipants(
      [1, 2, 3, 4, 5].map((n) => participant(n)),
      "local",
    );
    mount({ presenceStore: store });
    const group = document.querySelector(
      '[aria-label="People in this project"]',
    );
    expect(group?.querySelectorAll('[role="img"]').length).toBe(3);
    expect(group?.textContent).toContain("+2");
  });

  it("shows Save now in the project menu on a draft only", () => {
    const onSaveDraft = vi.fn();
    // Draft: the menu offers Save now.
    mount({ onSaveDraft, canSaveDraft: true });
    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Project: Untitled project"]',
      )!,
    );
    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Actions for Untitled project"]',
      )!,
    );
    const items = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
    const saveItem = items.find((item) => item.textContent === "Save now");
    expect(saveItem).toBeDefined();
    click(saveItem as HTMLElement);
    expect(onSaveDraft).toHaveBeenCalledOnce();
    cleanup();

    // Saved Project: no Save now.
    mount({ onSaveDraft: null });
    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Project: Untitled project"]',
      )!,
    );
    click(
      document.querySelector<HTMLElement>(
        '[aria-label="Actions for Untitled project"]',
      )!,
    );
    const items2 = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    ];
    const saveItem2 = items2.find((item) => item.textContent === "Save now");
    expect(saveItem2).toBeUndefined();
  });
});

const stale: RunButtonInput = {
  steps: [
    { id: "a", title: "Text input", isEngine: false },
    { id: "b", title: "Extract places", isEngine: false },
  ],
  states: {
    a: { state: "stale", lastResultFingerprint: "r" },
    b: { state: "stale", lastResultFingerprint: "r" },
  },
  preflight: { ready: ["a", "b"], blocked: [] },
  ownRun: null,
  others: null,
  canStart: true,
  draft: false,
  saving: false,
};

const openView: StageChromePublishInput = {
  stageOpen: true,
  reviewEditing: false,
  unsavedDecisionCount: 0,
  activeSavedViewId: null,
  activeViewDirty: false,
  canEditViews: true,
  canSaveCurrent: true,
  suggestedSaveTitle: "View",
  freshnessPanes: [{ nodeId: "b", title: "Map" }],
  presencePeople: [],
  presenceFollowing: null,
  observationFollowing: false,
  observationLocal: false,
};

async function mountWorkbenchBar({
  input = stale,
  chrome = openView,
  compact = false,
} = {}) {
  const stageChrome = createStageChromeStore();
  stageChrome.publish(chrome);
  const onUpdate = vi.fn();
  const onShowRuns = vi.fn();
  const onStopRun = vi.fn();
  const menu = await graphMenu(null);
  render(
    <WorkbenchProjectBar
      stageChrome={stageChrome}
      projectViews={[]}
      onOpenProjectView={vi.fn()}
      onCopyUseLink={vi.fn()}
      projectId="p1"
      openGraphId="p1"
      homeHref="/workspaces/personal/projects"
      crumb={{
        workspace: WORKSPACE,
        workspaces: [WORKSPACE],
        recent: [],
        projectsHref: (slug) => `/workspaces/${slug}/projects`,
        onOpenTeams: vi.fn(),
      }}
      projectName="Untitled project"
      canRename
      onRename={vi.fn()}
      onCopyLink={null}
      onExport={null}
      projectActions={null}
      graphMenu={menu}
      saving={input.saving}
      canEditProject
      roomStatus="idle"
      pendingCommandCount={0}
      hasPendingCommands={false}
      presenceStore={new ProjectRoomPresenceStore()}
      presenceCards={[]}
      savedViews={[]}
      onNavigate={vi.fn()}
      compact={compact}
      projectSheetOpen={false}
      onOpenProjectSheet={vi.fn()}
      runModel={runButtonModel(input)}
      freshnessInput={{
        run: runButtonModel({ ...input, ownRun: null }),
        steps: input.steps,
        states: input.states,
        expensive: new Set(["b"]),
        saved: new Map(),
      }}
      onUpdate={onUpdate}
      onShowRuns={onShowRuns}
      onStopRun={onStopRun}
    />,
  );
  return { stageChrome, onUpdate, onShowRuns, onStopRun };
}

describe("WorkbenchProjectBar View freshness", () => {
  it("names the stale pane and offers Update before Sync", async () => {
    const { onUpdate } = await mountWorkbenchBar();
    const slot = document.querySelector("header [data-run-slot]");
    const status = slot?.querySelector<HTMLElement>(
      '[data-run-freshness="stale"]',
    );
    const update = button("Update");

    expect(slot?.nextElementSibling?.getAttribute("data-sync")).toBe("saved");
    expect(status?.getAttribute("role")).toBe("status");
    expect(status?.textContent).toBe("Map and 1 other output out of date");
    expect(status?.title).toBe(status?.textContent);
    expect(slot?.querySelector("[data-run-update]")).toBe(update);
    expect(update.getAttribute("aria-label")).toBe(
      "Update: run the graph's 2 out-of-date steps",
    );
    expect(update.hasAttribute("aria-description")).toBe(false);
    expect(update.querySelector("[data-run-blocked]")).toBeNull();

    click(update);

    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it("tracks pane changes and distinguishes a View without output panes from empty Review", async () => {
    const { stageChrome } = await mountWorkbenchBar();
    const status = () =>
      document.querySelector("[data-run-freshness]")?.textContent;

    act(() =>
      stageChrome.publish({
        ...openView,
        freshnessPanes: [{ nodeId: "b", title: "Places" }],
      }),
    );

    expect(status()).toBe("Places and 1 other output out of date");

    act(() => stageChrome.publish({ ...openView, freshnessPanes: [] }));

    expect(status()).toBe("Text input and 1 other output out of date");

    act(() => stageChrome.publish({ ...openView, freshnessPanes: null }));

    expect(document.querySelector("[data-run-slot]")).toBeNull();
  });

  it("keeps the compact status in the Update button's accessible name and title", async () => {
    const { onUpdate } = await mountWorkbenchBar({ compact: true });
    const update = button("Update");

    expect(document.querySelector("[data-run-slot]")?.textContent).toBe(
      "Update",
    );
    expect(document.querySelector("[data-run-freshness]")).toBeNull();
    expect(
      update.querySelector('.staleMark[aria-hidden="true"]'),
    ).not.toBeNull();
    expect(update.title).toBe("Map and 1 other output out of date");
    expect(update.getAttribute("aria-label")).toBe(
      "Map and 1 other output out of date. Update: run the graph's 2 out-of-date steps",
    );

    click(update);

    expect(onUpdate).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "warns about blocked steps (compact %s)",
    async (compact) => {
      const input: RunButtonInput = {
        ...stale,
        preflight: {
          ready: ["a"],
          blocked: [
            {
              nodeId: "b",
              kind: "missing_engine",
              sentence: "Extract places needs an engine.",
              fix: "step.pickEngine",
            },
          ],
        },
      };

      await mountWorkbenchBar({ input, compact });

      expect(
        button("Update").querySelector("[data-run-blocked]"),
      ).not.toBeNull();
      expect(button("Update").disabled).toBe(false);
    },
  );

  it.each([false, true])(
    "explains why Update is disabled without showing the blocked warning (compact %s)",
    async (compact) => {
      const { onUpdate } = await mountWorkbenchBar({
        input: {
          ...stale,
          saving: true,
          preflight: {
            ready: ["a"],
            blocked: [
              {
                nodeId: "b",
                kind: "missing_engine",
                sentence: "Extract places needs an engine.",
                fix: "step.pickEngine",
              },
            ],
          },
        },
        compact,
      });
      const update = button("Update");

      click(update);

      expect(onUpdate).not.toHaveBeenCalled();
      expect(update.disabled).toBe(true);
      expect(update.querySelector("[data-run-blocked]")).toBeNull();
      expect(update.title).toBe("");
      expect(update.getAttribute("aria-description")).toBe("Waiting to save…");
      expect(
        update
          .closest('[role="group"][tabindex="0"]')
          ?.getAttribute("aria-label"),
      ).toBe("Waiting to save…");
    },
  );

  it("leaves the slot empty on Canvas", async () => {
    await mountWorkbenchBar({ chrome: { ...openView, stageOpen: false } });

    expect(document.querySelector("[data-run-slot]")).toBeNull();
  });

  it("leaves the slot empty when the View is up to date", async () => {
    const input: RunButtonInput = {
      ...stale,
      states: {
        a: { state: "fresh", lastResultFingerprint: "r" },
        b: { state: "fresh", lastResultFingerprint: "r" },
      },
    };

    await mountWorkbenchBar({ input });

    expect(document.querySelector("[data-run-slot]")).toBeNull();
  });

  it("hides stale outputs when Runs are hidden", async () => {
    await mountWorkbenchBar({ input: { ...stale, canStart: false } });

    expect(document.querySelector("[data-run-slot]")).toBeNull();
  });

  it("gives the slot to your active Run while other outputs are stale", async () => {
    const { onStopRun } = await mountWorkbenchBar({
      input: {
        ...stale,
        ownRun: {
          runId: "run-1",
          progress: { done: 0, failed: 0, total: 1, items: null },
          stopping: false,
        },
      },
    });

    click(button("Stop"));

    expect(onStopRun).toHaveBeenCalledExactlyOnceWith("run-1");
    expect(
      document.querySelector("[data-run-slot] [data-active-run]"),
    ).not.toBeNull();
    expect(
      document.querySelector("[data-run-freshness], [data-run-update]"),
    ).toBeNull();
  });

  it.each([false, true])(
    "keeps Update beside a peer's working step (compact %s)",
    async (compact) => {
      const { onUpdate, onShowRuns } = await mountWorkbenchBar({
        compact,
        input: {
          ...stale,
          others: { count: 1 },
          states: {
            ...stale.states,
            a: { state: "running", lastResultFingerprint: null },
          },
        },
      });

      click(button(compact ? "+1" : "1 active run"));
      click(button("Update"));

      expect(onShowRuns).toHaveBeenCalledOnce();
      expect(onUpdate).toHaveBeenCalledOnce();
      expect(
        document.querySelector("[data-run-slot] [title='Map out of date']"),
      ).not.toBeNull();
    },
  );
});
