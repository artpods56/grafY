// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { ProjectRoomPresenceStore } from "../../collaboration";
import type { PresenceParticipant } from "../../collaboration";
import { cleanup, click, render } from "../dialogs/test-render";
import { presencePeople } from "./PresenceAvatars";
import { ProjectBar, type ProjectBarProps } from "./ProjectBar";
import { syncStatus } from "./sync-status-model";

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

describe("ProjectBar", () => {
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
    expect(document.body.textContent).toContain("Main");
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
    expect(
      presencePeople([participant(1), participant(2, "a1")]).map(
        (person) => person.id,
      ),
    ).toEqual(["a1"]);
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
});
