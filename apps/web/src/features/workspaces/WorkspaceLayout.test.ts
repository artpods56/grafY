// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import type { Session, Workspace } from "@/lib/api";

import WorkspaceLayout, {
  isProjectFrameRoute,
  resolveSelectedWorkspace,
  sessionDisplayName,
  sessionInitials,
  useWorkspaceContext,
  workspaceCanManageMembers,
  workspaceDisplayName,
  workspaceFramePageLabel,
  workspaceRouteAccessState,
  workspaceRouteGraphId,
  workspaceSelectorLabel,
} from "./WorkspaceLayout";
import { WorkspaceRail } from "./WorkspaceRail";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const testState = vi.hoisted(() => ({
  pathname: "/workspaces/operations/projects",
  push: vi.fn(),
  listWorkspaces: vi.fn(),
  invitations: [] as unknown[],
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
  BrandLoader: () => React.createElement("span"),
  BrandWordmark: () => React.createElement("span"),
}));

vi.mock("@/components/theme", () => ({
  useTheme: () => ({ setPreference: vi.fn(), preference: "system" }),
}));

vi.mock("@/features/auth/AuthSessionBoundary", () => ({
  useAuthSession: () => ({ session: testSession, logout: vi.fn() }),
}));
vi.mock("./settings-overlay/use-settings-route", () => ({
  useSettingsRouteActions: () => ({ toggle: vi.fn() }),
}));
vi.mock("./settings-overlay/SettingsOverlay", () => ({
  SettingsOverlay: () => null,
}));
vi.mock("./workspace-commands", () => ({ useWorkspaceCommands: vi.fn() }));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  listWorkspaces: testState.listWorkspaces,
}));

vi.mock("@/hooks/use-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-api")>()),
  useMyWorkspaceInvitations: () => ({ data: testState.invitations }),
  // No operator status means Help shows no "Feedback reports" entry.
  useOperatorStatus: () => ({ data: undefined }),
}));

const mountedRoots = new Set<Root>();

afterEach(async () => {
  for (const root of mountedRoots) {
    await act(async () => root.unmount());
  }
  mountedRoots.clear();
  document.body.replaceChildren();
  testState.pathname = "/workspaces/operations/projects";
  testState.push.mockReset();
  testState.listWorkspaces.mockReset();
  testState.invitations = [];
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

describe("Workspace refresh", () => {
  function Project() {
    const { refreshWorkspaces } = useWorkspaceContext();
    return React.createElement(
      "button",
      { onClick: refreshWorkspaces },
      "Draft",
    );
  }

  async function mountProject() {
    testState.pathname = "/workspaces/operations/projects/p";
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    mountedRoots.add(root);
    const config = { provider: () => new Map(), shouldRetryOnError: false };
    const layout = React.createElement(
      WorkspaceLayout,
      null,
      React.createElement(Project),
    );
    const render = (key: string) =>
      act(async () =>
        root.render(
          React.createElement(
            SWRConfig,
            { value: config },
            React.cloneElement(layout, { key }),
          ),
        ),
      );
    await render("initial");
    return { host, render };
  }

  it.each([new TypeError("offline"), new ApiError(503, "busy")])(
    "keeps a mounted project on %s and offers retry",
    async (error) => {
      testState.listWorkspaces.mockResolvedValue([workspace([])]);
      const { host } = await mountProject();
      const draft = host.querySelector("button")!;
      testState.listWorkspaces.mockRejectedValueOnce(error);

      await act(async () => draft.click());

      expect(host.querySelector("button")).toBe(draft);
      const alert = host.querySelector('[role="alert"]')!;
      expect(alert.textContent).toContain("Couldn’t refresh");

      await act(async () => alert.querySelector("button")!.click());

      expect(host.querySelector('[role="alert"]')).toBeNull();
      expect(host.querySelector("button")).toBe(draft);
    },
  );

  it.each([401, 403, 404])(
    "keeps cached content hidden after HTTP %i across an offline retry and remount until access returns",
    async (status) => {
      testState.listWorkspaces
        .mockResolvedValueOnce([workspace([])])
        .mockRejectedValueOnce(new ApiError(status, "denied"))
        .mockRejectedValue(new TypeError("offline"));
      const { host, render } = await mountProject();
      expect(host.textContent).toContain("Draft");

      await act(async () => host.querySelector("button")!.click());

      expect(host.textContent).not.toContain("Draft");
      expect(host.textContent).toContain(
        status === 404 ? "Workspace not found" : "no longer have access",
      );

      await act(async () => host.querySelector("button")!.click());

      expect(testState.listWorkspaces).toHaveBeenCalledTimes(3);
      expect(host.textContent).not.toContain("Draft");

      await render("remount");

      expect(host.textContent).not.toContain("Draft");
      expect(host.textContent).toContain("Try again");

      testState.listWorkspaces.mockResolvedValue([workspace([])]);
      await act(async () => host.querySelector("button")!.click());

      expect(host.textContent).toContain("Draft");
    },
  );

  it("offers a full retry when no workspace has loaded", async () => {
    testState.listWorkspaces.mockRejectedValue(new TypeError("offline"));

    const { host } = await mountProject();

    expect(host.textContent).not.toContain("Draft");
    expect(host.textContent).toContain("Try again");
  });
});

async function renderRail(
  props: Partial<React.ComponentProps<typeof WorkspaceRail>> = {},
): Promise<HTMLDivElement> {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: true,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  await act(async () => {
    root.render(
      React.createElement(WorkspaceRail, {
        workspaces: [workspace([])],
        activeSlug: "operations",
        session: testSession,
        onLogout: vi.fn(async () => undefined),
        ...props,
      }),
    );
  });
  return container;
}

function byLabel(container: HTMLElement, label: string): HTMLElement | null {
  return container.querySelector<HTMLElement>(`[aria-label="${label}"]`);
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

  it("names the frame's page crumb for the Workspace pages, none elsewhere", () => {
    expect(workspaceFramePageLabel("/workspaces/me/projects")).toBe("Projects");
    expect(workspaceFramePageLabel("/workspaces/me/projects/")).toBe(
      "Projects",
    );
    expect(workspaceFramePageLabel("/workspaces/atlas/admin/feedback")).toBe(
      "Feedback reports",
    );
    expect(
      workspaceFramePageLabel("/workspaces/me/projects/new"),
    ).toBeUndefined();
    expect(workspaceFramePageLabel("/workspaces/me/settings")).toBeUndefined();
    expect(workspaceFramePageLabel("/admin/feedback")).toBeUndefined();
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

  it.each([
    [null, "U"],
    ["👩🏽‍💻 Ada", "👩🏽‍💻A"],
    ["élodie", "ÉL"],
  ])(
    "uses whole graphemes and a private fallback for %s",
    (display_name, expected) => {
      const session = { display_name, email: null, user_id: "ac01" };

      const initials = sessionInitials(session);

      expect(initials).toBe(expected);
    },
  );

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

describe("the Workspace rail", () => {
  it("leaves the Project frame to the Workbench: no rail inside a Project", () => {
    expect(isProjectFrameRoute("/workspaces/operations/projects/graph-a")).toBe(
      true,
    );
    expect(isProjectFrameRoute("/workspaces/operations/projects/new")).toBe(
      true,
    );
    expect(isProjectFrameRoute("/workspaces/operations/projects")).toBe(false);
    expect(isProjectFrameRoute("/workspaces/operations/settings")).toBe(false);
  });

  it("draws Projects, Help, Settings and the account, and no old rows", async () => {
    const container = await renderRail();
    const projects = container.querySelector<HTMLAnchorElement>(
      'nav a[href="/workspaces/operations/projects"]',
    );
    expect(projects?.textContent).toBe("Projects");
    expect(projects?.getAttribute("aria-current")).toBe("page");
    expect(byLabel(container, "Switch workspace")).not.toBeNull();
    expect(container.textContent).toContain("Help");
    expect(container.textContent).toContain("Settings");
    expect(byLabel(container, "Account menu")?.textContent).toContain(
      "ada@example.test",
    );
    for (const gone of [
      "Recent",
      "Invitations",
      "New project",
      "Send feedback",
      "All projects",
    ]) {
      expect(container.textContent).not.toContain(gone);
    }
  });

  it("opens the Settings overlay through the layout's opener", async () => {
    const onOpenSettings = vi.fn();
    const container = await renderRail({ onOpenSettings });
    await act(async () => byLabel(container, "Settings")?.click());
    expect(onOpenSettings).toHaveBeenCalledWith("general");
  });

  it("links Settings to the Projects page where no overlay is hosted", async () => {
    testState.pathname = "/workspaces";
    const container = await renderRail({
      activeSlug: undefined,
      workspaces: [workspace([], { kind: "personal", slug: "operations" })],
    });
    const settings = byLabel(container, "Settings");
    expect(settings?.tagName).toBe("A");
    expect(settings?.getAttribute("href")).toBe(
      "/workspaces/operations/projects?settings=general",
    );
  });

  it("counts pending invitations on Settings", async () => {
    testState.invitations = [{ id: "a" }];
    const container = await renderRail({ onOpenSettings: vi.fn() });
    const settings = byLabel(container, "Settings, 1 invitation");
    expect(settings).not.toBeNull();
    expect(settings?.textContent).toContain("1");
  });

  it("toggles collapsed state via the sidebar header button", async () => {
    const container = await renderRail();
    await act(async () => byLabel(container, "Collapse sidebar")?.click());
    expect(document.documentElement.dataset.railCollapsed).toBe("true");
    await act(async () => byLabel(container, "Expand sidebar")?.click());
    expect(document.documentElement.dataset.railCollapsed).toBe("false");
  });
});
