// @vitest-environment jsdom

import { afterEach, describe, expect, it, vi } from "vitest";

import { button, cleanup, click, render } from "../dialogs/test-render";
import type { GraphMenuModel } from "../project-bar/use-graph-menu";
import { ProjectSheet, type ProjectSheetProps } from "./ProjectSheet";

afterEach(cleanup);

const PERSONAL = {
  id: "w1",
  slug: "personal",
  name: "Personal",
  kind: "personal" as const,
};
const TEAM = {
  id: "w2",
  slug: "archive",
  name: "Archive",
  kind: "shared" as const,
};

function graphMenu(overrides: Partial<GraphMenuModel> = {}): GraphMenuModel {
  return {
    open: false,
    setOpen: vi.fn(),
    graphs: [
      { id: "g1", name: "Main" },
      { id: "g2", name: "Report" },
    ] as unknown as GraphMenuModel["graphs"],
    openGraph: { id: "g1", name: "Main" } as GraphMenuModel["openGraph"],
    breadcrumb: "Main",
    triggerLabel: "Graph: Main",
    canEdit: true,
    canDelete: true,
    canSwitch: true,
    blockedReason: null,
    backLabel: null,
    trailText: null,
    openCallLabel: null,
    dialog: null,
    switchTo: vi.fn(),
    add: vi.fn(),
    duplicate: vi.fn(),
    requestRename: vi.fn(),
    requestDelete: vi.fn(),
    openSelectedCall: vi.fn(),
    back: vi.fn(),
    closeDialog: vi.fn(),
    confirmRename: vi.fn(),
    confirmDelete: vi.fn(),
    ...overrides,
  };
}

function mount(overrides: Partial<ProjectSheetProps> = {}): ProjectSheetProps {
  const props: ProjectSheetProps = {
    projectViews: [],
    activeSavedViewId: null,
    activeViewDirty: false,
    onUpdateActiveView: vi.fn(),
    onResetActiveView: vi.fn(),
    onOpenProjectView: vi.fn(),
    onCopyUseLink: vi.fn(),
    open: true,
    onOpenChange: vi.fn(),
    projectName: "Parish register 1843",
    canRename: true,
    onRename: vi.fn(),
    graphMenu: graphMenu(),
    onCopyLink: vi.fn(),
    onExport: vi.fn(),
    crumb: {
      workspace: PERSONAL,
      workspaces: [PERSONAL, TEAM],
      recent: [
        {
          id: "p2",
          name: "Baptisms 1850",
          href: "/workspaces/personal/projects/p2",
        },
      ],
      projectsHref: (slug) => `/workspaces/${slug}/projects`,
      onOpenTeams: () => {},
    },
    onNavigate: vi.fn(),
    presenceStore: null,
    onOpenSettings: vi.fn(),
    onShortcuts: vi.fn(),
    account: { name: "Dev", email: "dev@grafy.local", onLogout: vi.fn() },
    ...overrides,
  };
  render(<ProjectSheet {...props} />);
  return props;
}

describe("ProjectSheet", () => {
  it("disambiguates colliding view titles, offers Open in Use mode, and copies the active View link", () => {
    const props = mount({
      activeSavedViewId: "view-a",
      projectViews: [
        { graphId: "g1", graphName: "Main", viewId: "view-a", title: "Map" },
        { graphId: "g2", graphName: "Report", viewId: "view-a", title: "Map" },
        {
          graphId: "g2",
          graphName: "Report",
          viewId: "view-b",
          title: "Summary",
        },
      ],
    });
    click(button("Copy Use link"));
    expect(props.onCopyUseLink).toHaveBeenCalledWith({
      graphId: "g1",
      viewId: "view-a",
    });
    click(button("Open in Use mode"));
    expect(props.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "g1", viewId: "view-a" },
      "use",
    );
    // Unique title has no redundant graph suffix; colliding title includes graphName.
    click(button("Summary"));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(props.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "g2", viewId: "view-b" },
      "edit",
    );
    click(button("Map · Report"));
    expect(props.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "g2", viewId: "view-a" },
      "edit",
    );
  });

  it("routes viewers to Use mode in the sheet", () => {
    const props = mount({
      openInUse: true,
      projectViews: [
        {
          graphId: "g2",
          graphName: "Report",
          viewId: "view-b",
          title: "Summary",
        },
      ],
    });
    click(button("Summary"));
    expect(props.onOpenProjectView).toHaveBeenCalledWith(
      { graphId: "g2", viewId: "view-b" },
      "use",
    );
  });

  it("retains a dirty layout when a different view is requested", () => {
    const props = mount({
      activeViewDirty: true,
      projectViews: [
        { graphId: "g2", graphName: "Report", viewId: "view-b", title: "Map" },
      ],
    });
    const row = Array.from(document.querySelectorAll("button")).find((item) =>
      item.textContent?.startsWith("Map"),
    );
    expect(row?.disabled).toBe(true);
    expect(row?.textContent).toContain("Update or reset");
    expect(props.onOpenProjectView).not.toHaveBeenCalled();
    click(button("Update view"));
    expect(props.onUpdateActiveView).toHaveBeenCalledOnce();
    click(button("Reset to saved"));
    expect(props.onResetActiveView).toHaveBeenCalledOnce();
  });
  it("is titled with the project and holds the menus of the wide bar", () => {
    mount();
    const sheet = document.querySelector('[role="dialog"]');
    expect(sheet?.querySelector("h2")?.textContent).toBe(
      "Parish register 1843",
    );
    const text = sheet?.textContent ?? "";
    for (const row of [
      "Rename project",
      "Copy link to this view",
      "Export project file",
      "Graphs",
      "New graph…",
      "Switch project",
      "Baptisms 1850",
      "Workspace",
      "All projects",
      "Settings",
      "Keyboard shortcuts",
      "Log out",
    ]) {
      expect(text, row).toContain(row);
    }
  });

  it("switches Graph and closes first", () => {
    const props = mount();
    click(button("Report"));
    expect(props.onOpenChange).toHaveBeenCalledWith(false);
    expect(props.graphMenu?.switchTo).toHaveBeenCalledWith("g2");
    expect(button("Main").getAttribute("aria-current")).toBe("true");
  });

  it("refuses to switch Graph with the reason while it may not", () => {
    mount({
      graphMenu: graphMenu({
        canSwitch: false,
        blockedReason: "Wait until your changes are saved.",
      }),
    });
    const report = Array.from(document.querySelectorAll("button")).find((b) =>
      b.textContent?.startsWith("Report"),
    );
    expect(report?.disabled).toBe(true);
    expect(report?.textContent).toContain("Wait until your changes are saved");
  });

  it("leaves for another project or Workspace through the guard", () => {
    const props = mount();
    click(button("Baptisms 1850"));
    expect(props.onNavigate).toHaveBeenCalledWith(
      "/workspaces/personal/projects/p2",
    );
    click(button("Archive"));
    expect(props.onNavigate).toHaveBeenCalledWith(
      "/workspaces/archive/projects",
    );
  });

  it("opens the rename dialog from Rename project", () => {
    mount();
    expect(document.querySelector("input")).toBeNull();
    click(button("Rename project"));
    expect(
      (document.querySelector("input") as HTMLInputElement | null)?.value,
    ).toBe("Parish register 1843");
  });
});
