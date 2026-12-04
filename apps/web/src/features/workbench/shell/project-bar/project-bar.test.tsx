// @vitest-environment jsdom

import * as React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ProjectRoomPresenceStore } from "../../collaboration";
import type { PresenceParticipant } from "../../collaboration";
import { cleanup, click, render, typeInto } from "../dialogs/test-render";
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
      teamsHref: "/workspaces/personal/settings",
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

function nameInput(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Project name"]',
  );
  if (!input) throw new Error("No name field");
  return input;
}

function key(target: HTMLElement, value: string) {
  React.act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key: value, bubbles: true }),
    );
  });
}

describe("ProjectBar", () => {
  it("says a draft is not saved yet, in the Sync status", () => {
    mount();
    const status = document.querySelector('[role="status"]');
    expect(status?.getAttribute("aria-label")).toBe("Sync status");
    expect(status?.textContent).toBe("Not saved yet");
  });

  it("renames in place: Enter commits", () => {
    const props = mount();
    click(nameButton("Untitled project"));
    typeInto(nameInput(), "Parish register 1843");
    key(nameInput(), "Enter");
    expect(props.onRename).toHaveBeenCalledWith("Parish register 1843");
    expect(
      document.querySelector('input[aria-label="Project name"]'),
    ).toBeNull();
  });

  it("renames in place: Esc cancels", () => {
    const props = mount({ projectName: "Parish register" });
    click(nameButton("Parish register"));
    typeInto(nameInput(), "Something else");
    key(nameInput(), "Escape");
    expect(props.onRename).not.toHaveBeenCalled();
    expect(nameButton("Parish register")).toBeTruthy();
  });

  it("keeps a viewer from renaming", () => {
    mount({ canRename: false, projectName: "Shared" });
    expect(nameButton("Shared").disabled).toBe(true);
  });

  it("leaves through the guard from ◆ All projects", () => {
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
