// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { ProjectRoomPresenceStore } from "../../collaboration";
import type { PresenceParticipant } from "../../collaboration";
import { renderHook } from "../../test/renderHook";
import { cleanup, click, render } from "../dialogs/test-render";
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
              graphId: "main",
              graphName: "Main",
              viewId: "v1",
              title: "Review totals",
            },
          ]}
          openGraphId="main"
          switchBlocked={null}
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
      graph_id: null,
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
