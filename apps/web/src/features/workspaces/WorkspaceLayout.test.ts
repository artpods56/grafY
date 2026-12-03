// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { Session, Workspace } from "@/lib/api";

import {
  WorkspaceRail,
  lastOpenProjectIds,
  resolveSelectedWorkspace,
  sessionDisplayName,
  sessionInitials,
  workspaceCanManageMembers,
  workspaceDisplayName,
  workspaceMobileContextLabel,
  workspaceRouteAccessState,
  workspaceRouteGraphId,
  workspaceSelectorLabel,
} from "./WorkspaceLayout";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  pathname: "/workspaces/operations/projects/graph-a",
  push: vi.fn(),
  setPreference: vi.fn(),
  logout: vi.fn(async () => undefined),
  /** What an open workbench publishes to the rail; null with none open. */
  chrome: null as Record<string, unknown> | null,
  savedProjects: [] as Array<{
    id: string;
    name: string;
    revision: number;
    node_count: number;
    edge_count: number;
    graph_count: number;
    updated_at: string;
    draft_pending: boolean;
  }>,
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "operations" }),
  usePathname: () => testState.pathname,
  useRouter: () => ({ push: testState.push }),
}));

vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) =>
    React.createElement("a", props, children),
}));

vi.mock("@/components/brand", () => ({
  BrandIcon: () => React.createElement("span"),
  BrandWordmark: () => React.createElement("span"),
}));

vi.mock("@/components/theme", () => ({
  useTheme: () => ({
    cycleTheme: vi.fn(),
    setPreference: testState.setPreference,
    preference: "system",
  }),
}));

vi.mock("@/components/threshold-status", () => ({
  ThresholdStatus: () => null,
}));

vi.mock("@/components/ui/dialog", () => ({
  Dialog: ({ open, children }: { open: boolean; children: React.ReactNode }) =>
    open ? React.createElement("div", { role: "dialog" }, children) : null,
  DialogBody: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", null, children),
  DialogContent: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", null, children),
  DialogDescription: ({ children }: { children: React.ReactNode }) =>
    React.createElement("p", null, children),
  DialogHeader: ({ children }: { children: React.ReactNode }) =>
    React.createElement("div", null, children),
  DialogTitle: ({ children }: { children: React.ReactNode }) =>
    React.createElement("h2", null, children),
}));

vi.mock("swr", () => ({
  useSWRConfig: () => ({ mutate: vi.fn() }),
}));

vi.mock("@/features/auth/AuthSessionBoundary", () => ({
  useAuthSession: () => ({ session: testSession, logout: vi.fn() }),
}));

vi.mock("@/features/workbench/shell/WorkbenchChromeContext", () => ({
  useWorkbenchChrome: () => testState.chrome,
}));

vi.mock("@/hooks/use-api", () => ({
  useWorkspaceProjects: () => ({
    data: { projects: testState.savedProjects },
    mutate: vi.fn(),
  }),
  useProjectSummaryRefresh: () => vi.fn(),
  useWorkspaces: () => ({ data: [] }),
  useMyWorkspaceInvitations: () => ({ data: [], mutate: vi.fn() }),
  // No operator status means the rail shows no "Feedback reports" entry.
  useOperatorStatus: () => ({ data: undefined }),
}));

const mountedRoots = new Set<Root>();

afterEach(async () => {
  for (const root of mountedRoots) {
    await act(async () => root.unmount());
  }
  mountedRoots.clear();
  document.body.replaceChildren();
  testState.pathname = "/workspaces/operations/projects/graph-a";
  testState.push.mockReset();
  testState.setPreference.mockReset();
  testState.logout.mockClear();
  testState.savedProjects = [];
  testState.chrome = null;
  lastOpenProjectIds.clear();
  window.localStorage.clear();
  delete document.documentElement.dataset.railCollapsed;
  vi.unstubAllGlobals();
});

const workspace = (
  capabilities: readonly Workspace["capabilities"][number][],
  overrides: Partial<Workspace> = {},
): Workspace => ({
  id: "workspace-1",
  name: "Operations",
  slug: "operations",
  kind: "shared",
  role: "owner",
  capabilities,
  ...overrides,
});

const testSession: Session = {
  id: "session-1",
  user_id: "user-1",
  display_name: "Ada Lovelace",
  email: "ada@example.test",
  current: true,
  created_at: "2026-08-15T00:00:00Z",
  expires_at: "2026-08-16T00:00:00Z",
  last_used_at: null,
  revoked_at: null,
};

async function renderWorkspaceRail(
  workspaces: readonly Workspace[] = [workspace([])],
): Promise<{
  container: HTMLDivElement;
  rerender: () => Promise<void>;
}> {
  const media = {
    matches: true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  };
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => media),
  );
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    callback(0);
    return 1;
  });
  vi.stubGlobal("cancelAnimationFrame", vi.fn());

  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  const rerender = async () => {
    await act(async () => {
      root.render(
        React.createElement(WorkspaceRail, {
          workspaces,
          activeSlug: "operations",
          session: testSession,
          onLogout: vi.fn(),
        }),
      );
    });
  };
  await rerender();
  return { container, rerender };
}

describe("workspace route and capability state", () => {
  it("distinguishes direct missing routes from revoked access", () => {
    expect(workspaceRouteAccessState("unknown", undefined, undefined)).toBe(
      "missing",
    );
    expect(
      workspaceRouteAccessState("operations", undefined, {
        slug: "operations",
        id: "workspace-1",
      }),
    ).toBe("revoked");
    expect(
      workspaceRouteAccessState("operations", workspace([]), {
        slug: "operations",
        id: "workspace-1",
      }),
    ).toBe("available");
  });

  it("only exposes member management while the server capability is present", () => {
    expect(workspaceCanManageMembers(workspace(["manage_members"]))).toBe(true);
    expect(workspaceCanManageMembers(workspace([]))).toBe(false);
  });

  it("resolves the open graph so the rail can highlight it", () => {
    expect(workspaceRouteGraphId("/workspaces/team")).toBeNull();
    expect(workspaceRouteGraphId("/workspaces/team/projects/new")).toBeNull();
    expect(
      workspaceRouteGraphId(
        "/workspaces/team/projects/00000000-0000-0000-0000-000000000001",
      ),
    ).toBe("00000000-0000-0000-0000-000000000001");
    expect(
      workspaceRouteGraphId(
        "/workspaces/team/projects/00000000-0000-0000-0000-000000000001/runs",
      ),
    ).toBe("00000000-0000-0000-0000-000000000001");
  });

  it("labels a personal workspace as My projects in the UI", () => {
    expect(
      workspaceDisplayName(
        workspace([], { kind: "personal", name: "Personal workspace" }),
      ),
    ).toBe("My projects");
    expect(workspaceDisplayName(workspace([], { name: "Operations" }))).toBe(
      "Operations",
    );
  });

  it("labels the workspace switcher as Personal by default", () => {
    expect(workspaceSelectorLabel(undefined)).toBe("Personal");
    expect(
      workspaceSelectorLabel(
        workspace([], { kind: "personal", name: "Personal workspace" }),
      ),
    ).toBe("Personal");
    expect(workspaceSelectorLabel(workspace([], { name: "Operations" }))).toBe(
      "Operations",
    );
  });

  it("labels the mobile header with route context instead of a fallback workspace", () => {
    const personal = workspace([], {
      kind: "personal",
      name: "Personal workspace",
    });

    expect(workspaceMobileContextLabel("/graphs", personal)).toBe("Projects");
    expect(workspaceMobileContextLabel("/workspaces", personal)).toBe(
      "Teams & access",
    );
    expect(
      workspaceMobileContextLabel("/workspaces/operations/settings", personal),
    ).toBe("Settings");
    expect(
      workspaceMobileContextLabel(
        "/workspaces/operations/projects/graph-1",
        workspace([], { name: "Operations" }),
      ),
    ).toBe("Operations");
    expect(workspaceMobileContextLabel("/unknown", personal)).toBe("Projects");
  });

  it("resolves the selected workspace to the active slug, else personal", () => {
    const personal = workspace([], {
      kind: "personal",
      id: "workspace-personal",
      slug: "personal",
    });
    const team = workspace([], {
      id: "workspace-team",
      slug: "operations",
      name: "Operations",
    });
    expect(resolveSelectedWorkspace([personal, team], "operations")).toBe(team);
    expect(resolveSelectedWorkspace([personal, team], "missing")).toBe(
      personal,
    );
    expect(resolveSelectedWorkspace([personal, team], undefined)).toBe(
      personal,
    );
    expect(resolveSelectedWorkspace(undefined, undefined)).toBeUndefined();
  });

  it("derives account label and initials from the session profile", () => {
    expect(
      sessionDisplayName({
        display_name: "Ada Lovelace",
        email: "ada@example.test",
        user_id: "user-1",
      }),
    ).toBe("Ada Lovelace");
    expect(
      sessionInitials({
        display_name: "Ada Lovelace",
        email: "ada@example.test",
        user_id: "user-1",
      }),
    ).toBe("AL");
    expect(
      sessionInitials({
        display_name: null,
        email: "ada@example.test",
        user_id: "user-1",
      }),
    ).toBe("AD");
  });
});

describe("workspace rail route lifecycle", () => {
  it("opens the graph list in the selected workspace", async () => {
    testState.pathname = "/workspaces/operations/projects";
    const { container } = await renderWorkspaceRail();
    const allGraphs = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "All projects",
    );

    expect(allGraphs?.getAttribute("data-active")).toBe("true");
    await act(async () => allGraphs?.click());

    expect(testState.push).toHaveBeenCalledWith(
      "/workspaces/operations/projects",
    );
  });

  it("switches workspace while preserving the current section", async () => {
    const atlas = workspace([], {
      id: "workspace-2",
      name: "Atlas",
      slug: "atlas",
    });
    testState.pathname = "/workspaces/operations/settings";
    const { container, rerender } = await renderWorkspaceRail([
      workspace([]),
      atlas,
    ]);
    const chooseAtlas = async () => {
      await act(async () => {
        container
          .querySelector<HTMLButtonElement>(
            'button[aria-label="Switch workspace"]',
          )!
          .click();
      });
      const row = [
        ...document.body.querySelectorAll<HTMLElement>(
          '[role="menuitemradio"]',
        ),
      ].find((item) => item.textContent === "Atlas");
      await act(async () => row!.click());
    };

    await chooseAtlas();
    expect(testState.push).toHaveBeenCalledWith("/workspaces/atlas/settings");

    testState.push.mockReset();
    testState.pathname = "/workspaces/operations/projects/graph-a";
    await rerender();
    await chooseAtlas();
    expect(testState.push).toHaveBeenCalledWith("/workspaces/atlas/projects");
  });

  it("remembers the open Project after leaving it for settings", async () => {
    const { rerender } = await renderWorkspaceRail();
    expect(lastOpenProjectIds.get("workspace-1")).toBe("graph-a");

    testState.pathname = "/workspaces/operations/settings";
    await rerender();
    expect(lastOpenProjectIds.get("workspace-1")).toBe("graph-a");
  });

  it("opens settings for the active workspace", async () => {
    const { container } = await renderWorkspaceRail();
    const settings = [...container.querySelectorAll("button")].find(
      (button) => button.textContent?.trim() === "Settings",
    );

    await act(async () => settings?.click());

    expect(testState.push).toHaveBeenCalledWith(
      "/workspaces/operations/settings",
    );
  });

  it("offers the Library panel only while a workbench is open", async () => {
    const artifactsButton = (container: HTMLElement) =>
      [...container.querySelectorAll("button")].find(
        (button) => button.textContent?.trim() === "Library",
      );

    const { container, rerender } = await renderWorkspaceRail();
    expect(artifactsButton(container)).toBeUndefined();

    const toggleSidePanel = vi.fn();
    testState.chrome = {
      activeGraphId: "graph-a",
      graphName: "Graph A",
      isDirty: false,
      saving: false,
      canSave: false,
      save: vi.fn(),
      renameGraph: vi.fn(),
      deleteGraph: vi.fn(),
      sidePanelOpen: false,
      toggleSidePanel,
      generatedPanelOpen: false,
      toggleGeneratedPanel: vi.fn(),
    };
    await rerender();
    const button = artifactsButton(container);
    expect(button?.getAttribute("aria-expanded")).toBe("false");
    expect(button?.getAttribute("data-active")).toBeNull();

    await act(async () => button?.click());
    expect(toggleSidePanel).toHaveBeenCalledTimes(1);

    testState.chrome = { ...testState.chrome, sidePanelOpen: true };
    await rerender();
    expect(artifactsButton(container)?.getAttribute("aria-expanded")).toBe(
      "true",
    );
    expect(artifactsButton(container)?.getAttribute("aria-controls")).toBe(
      "grafy-side-panel",
    );
    expect(artifactsButton(container)?.getAttribute("data-active")).toBe(
      "true",
    );
  });

  it("does not reopen a mobile drawer after navigating away and back", async () => {
    const { container, rerender } = await renderWorkspaceRail();
    const openNavigation = container.querySelector<HTMLButtonElement>(
      "[aria-label='Open navigation']",
    );
    // The rail is stubbed to a phone viewport, so an open drawer is a dialog.
    const drawer = () =>
      container.querySelector<HTMLElement>("#grafy-primary-navigation");

    await act(async () => openNavigation?.click());
    expect(drawer()?.getAttribute("role")).toBe("dialog");
    expect(drawer()?.getAttribute("aria-modal")).toBe("true");

    testState.pathname = "/workspaces/operations/projects/graph-b";
    await rerender();
    expect(drawer()?.getAttribute("role")).toBeNull();
    expect(drawer()?.getAttribute("aria-modal")).toBeNull();

    testState.pathname = "/workspaces/operations/projects/graph-a";
    await rerender();
    expect(drawer()?.getAttribute("role")).toBeNull();
    expect(drawer()?.getAttribute("aria-modal")).toBeNull();
  });

  it("keeps the mobile navigation toggle a named button with its expanded state", async () => {
    const { container } = await renderWorkspaceRail();
    const toggle = container.querySelector<HTMLButtonElement>(
      "button[aria-controls='grafy-primary-navigation']",
    );

    expect(toggle?.getAttribute("aria-label")).toBe("Open navigation");
    expect(toggle?.getAttribute("aria-expanded")).toBe("false");
    expect(toggle?.getAttribute("aria-controls")).toBe(
      "grafy-primary-navigation",
    );

    await act(async () => toggle?.click());

    expect(toggle?.getAttribute("aria-expanded")).toBe("true");
    expect(toggle?.getAttribute("aria-label")).toBe("Close navigation");
  });

  it("keeps recent projects without redundant sidebar controls or icons", async () => {
    testState.savedProjects = [
      {
        id: "project-a",
        name: "Monthly extraction",
        revision: 1,
        node_count: 2,
        edge_count: 1,
        graph_count: 3,
        updated_at: "2026-09-01T12:00:00Z",
        draft_pending: false,
      },
    ];
    const { container } = await renderWorkspaceRail();
    const recentProject = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Monthly extraction"]',
    );

    expect(container.textContent).not.toContain("Quick switch");
    expect(container.querySelector('[aria-label="Graph location"]')).toBeNull();
    expect(recentProject).not.toBeNull();
    expect(recentProject?.querySelector("svg")).toBeNull();

    // The rail row is a Project, so it opens the Project's own Workbench.
    await act(async () => recentProject?.click());
    expect(testState.push).toHaveBeenCalledWith(
      "/workspaces/operations/projects/project-a",
    );
  });

  it("toggles collapsed state via the explicit sidebar header button", async () => {
    const { container } = await renderWorkspaceRail();
    const collapseButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Collapse sidebar"]',
    );
    expect(collapseButton).not.toBeNull();
    expect(collapseButton?.getAttribute("aria-expanded")).toBe("true");
    expect(document.documentElement.dataset.railCollapsed).toBe("false");

    await act(async () => collapseButton?.click());

    const expandButton = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Expand sidebar"]',
    );
    expect(expandButton).not.toBeNull();
    expect(expandButton?.getAttribute("aria-expanded")).toBe("false");
    expect(document.documentElement.dataset.railCollapsed).toBe("true");

    await act(async () => expandButton?.click());
    expect(document.documentElement.dataset.railCollapsed).toBe("false");
  });

  it("groups Save, Library, and Results inside the Projects navigation when a workbench is open", async () => {
    testState.chrome = {
      activeGraphId: "graph-a",
      graphName: "Graph A",
      isDirty: false,
      saving: false,
      canSave: false,
      save: vi.fn(),
      renameGraph: vi.fn(),
      deleteGraph: vi.fn(),
      sidePanelOpen: false,
      toggleSidePanel: vi.fn(),
      generatedPanelOpen: true,
      toggleGeneratedPanel: vi.fn(),
    };
    const { container } = await renderWorkspaceRail();
    const projectsNav = container.querySelector('nav[aria-label="Projects"]');
    const thisProjectGroup = projectsNav?.querySelector('[role="group"]');
    expect(thisProjectGroup).not.toBeNull();
    expect(thisProjectGroup?.textContent).toContain("This project");
    expect(thisProjectGroup?.textContent).toContain("Saved");
    expect(thisProjectGroup?.textContent).toContain("Library");
    expect(thisProjectGroup?.textContent).toContain("Results");
  });

  it("exposes Light, Dark, and System theme options in the account popover", async () => {
    const { container } = await renderWorkspaceRail();
    const accountTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Account menu"]',
    );
    expect(
      container.querySelector(".grafy-workspace-rail__account-email")
        ?.textContent,
    ).toBe("ada@example.test");

    await act(async () => accountTrigger?.click());

    const themeGroup = document.body.querySelector(
      '[role="radiogroup"][aria-label="Theme"]',
    );
    expect(themeGroup).not.toBeNull();
    const darkOption = [
      ...(themeGroup?.querySelectorAll('[role="radio"]') ?? []),
    ].find((option) => option.textContent?.includes("Dark")) as
      HTMLElement | undefined;
    expect(darkOption).toBeDefined();

    await act(async () => darkOption?.click());
    expect(testState.setPreference).toHaveBeenCalledWith("dark");
  });

  it("opens and closes the Safari installation instructions from the account popover", async () => {
    const { container } = await renderWorkspaceRail();
    const accountTrigger = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Account menu"]',
    );
    await act(async () => accountTrigger?.click());

    const help = document.body.querySelector<HTMLDetailsElement>(
      "[data-account-menu] details",
    );
    const summary = help?.querySelector("summary");
    expect(summary?.textContent).toBe("Add to Home Screen");
    expect(help?.open).toBe(false);

    await act(async () => summary?.click());
    expect(help?.open).toBe(true);
    expect(help?.querySelector("p")?.textContent).toBe(
      "On iPhone or iPad, open Grafy in Safari. Tap Share, then Add to Home Screen. If you see Open as Web App, turn it on. Tap Add.",
    );

    await act(async () => summary?.click());
    expect(help?.open).toBe(false);
  });
});
