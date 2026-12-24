// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { mutate } from "swr";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ProjectBrowserItem, Workspace } from "@/lib/api";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const browserState = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  mutate: vi.fn(async () => undefined),
  data: undefined as { projects: ProjectBrowserItem[] } | undefined,
  error: undefined as Error | undefined,
  isLoading: false,
  workspace: {
    id: "workspace-atlas",
    name: "Atlas",
    slug: "atlas",
    kind: "shared",
    role: "editor",
    capabilities: ["view_project", "create_project"],
  } as Workspace,
  /** The address the page is mounted on, as the browser would report it. */
  pathname: "/workspaces/atlas/projects",
  search: "",
  /** False holds the address still, so a write that has not landed can be seen. */
  landWrites: true,
}));

const apiMocks = vi.hoisted(() => ({
  useMyProjects: vi.fn(),
  useProjectSummaryRefresh: vi.fn(),
  importProject: vi.fn(),
  listProjectTrash: vi.fn(),
  restoreProjectFromTrash: vi.fn(),
  starProject: vi.fn(async () => ({ starred: true, last_opened_at: null })),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: browserState.push, replace: browserState.replace }),
  usePathname: () => browserState.pathname,
  useSearchParams: () => new URLSearchParams(browserState.search),
}));

vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));

vi.mock("@/features/workspaces/WorkspaceLayout", () => ({
  useWorkspaceContext: () => ({
    workspace: browserState.workspace,
    workspaces: [browserState.workspace],
  }),
  workspaceSelectorLabel: (workspace: { name: string; kind: string }) =>
    workspace.kind === "personal" ? "Personal" : workspace.name,
}));

vi.mock("@/hooks/use-api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/hooks/use-api")>()),
  useMyProjects: apiMocks.useMyProjects,
  useProjectFolders: () => ({
    data: { folders: [{ id: "folder-1", name: "Registers" }] },
    mutate: vi.fn(),
  }),
  useProjectSummaryRefresh: apiMocks.useProjectSummaryRefresh,
}));

vi.mock("@/lib/api/projects", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/api/projects")>(
      "@/lib/api/projects",
    );
  return {
    ...actual,
    importProject: apiMocks.importProject,
    listProjectTrash: apiMocks.listProjectTrash,
    restoreProjectFromTrash: apiMocks.restoreProjectFromTrash,
    starProject: apiMocks.starProject,
  };
});

import { WorkspaceGraphBrowser } from "./WorkspaceGraphBrowser";

const roots: Root[] = [];
let activeRoot: Root | null = null;

/** A browser row is a Project: one summary per Project, not per Graph. */
function project(
  id: string,
  name: string,
  updatedAt = "2026-08-10T10:00:00Z",
  overrides: Partial<ProjectBrowserItem> = {},
): ProjectBrowserItem {
  return {
    id,
    name,
    node_count: 3,
    edge_count: 2,
    graph_count: 1,
    revision: 4,
    updated_at: updatedAt,
    draft_pending: false,
    archived: false,
    archived_at: null,
    creator: null,
    folder: null,
    last_opened_at: null,
    starred: false,
    location: {
      id: "workspace-atlas",
      kind: "shared",
      name: "Atlas",
      slug: "atlas",
    },
    ...overrides,
  };
}

const INTAKE_PROJECTS: ProjectBrowserItem[] = [
  project("project-invoice", "Invoice intake", "2026-08-12T10:00:00Z"),
  project("project-archive", "Invoice archive audit", "2026-08-11T10:00:00Z"),
  project("project-sync", "Nightly sync", "2026-08-10T10:00:00Z"),
];

/** A write that reaches the address turns into a re-render, as it does live. */
function landWrite(href: unknown) {
  if (!browserState.landWrites || typeof href !== "string") return;
  const [, search = ""] = href.split("?");
  browserState.search = search;
}

function replaceCalls(): string[] {
  return browserState.replace.mock.calls.map(([href]) => String(href));
}

function lastWrite(): string {
  const calls = replaceCalls();
  if (calls.length === 0) throw new Error("No address write happened");
  return calls[calls.length - 1]!;
}

/** Move the address by hand: what reload, Back, and Forward do to this page. */
async function setUrl(search: string) {
  browserState.search = search.startsWith("?") ? search.slice(1) : search;
  await rerender();
}

async function rerender() {
  const root = activeRoot;
  if (!root) throw new Error("Nothing is mounted");
  await act(async () => {
    root.render(<WorkspaceGraphBrowser />);
  });
}

async function renderBrowser(search = "") {
  browserState.search = search.startsWith("?") ? search.slice(1) : search;
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  activeRoot = root;
  await act(async () => root.render(<WorkspaceGraphBrowser />));
  return container;
}

function button(container: ParentNode, name: string): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll("button")).find(
    (candidate) => candidate.textContent?.includes(name),
  );
  if (!match) throw new Error(`Button not found: ${name}`);
  return match;
}

function searchInput(container: ParentNode): HTMLInputElement {
  const input = container.querySelector<HTMLInputElement>(
    'input[aria-label="Search projects"]',
  );
  if (!input) throw new Error("Search input not found");
  return input;
}

/**
 * One row per Project: the link inside a list item of the labelled project list.
 * Rows are read off the accessible structure rather than a class name, because
 * the list's styling is StyleX and carries no hook to select.
 */
function rowLinks(container: ParentNode): HTMLAnchorElement[] {
  return Array.from(
    container.querySelectorAll<HTMLAnchorElement>(
      'ul[aria-label="Projects"] > li > a',
    ),
  );
}

/** The project name leads the row link. */
function rowTitles(container: ParentNode): string[] {
  return rowLinks(container).map(
    (row) => row.querySelector("span")?.textContent ?? "",
  );
}

/**
 * Recent/All is one labelled radio group rather than a pair of toggle buttons,
 * so its state is read off `aria-checked`.
 */
function viewOption(container: ParentNode, label: string): HTMLElement {
  const group = container.querySelector('[role="radiogroup"]');
  if (!group) throw new Error("Project view radio group not found");
  expect(group.getAttribute("aria-label")).toBe("Project views");
  const match = Array.from(
    group.querySelectorAll<HTMLElement>('[role="radio"]'),
  ).find((option) => option.textContent?.includes(label));
  if (!match) throw new Error(`Project view option not found: ${label}`);
  return match;
}

function viewChecked(container: ParentNode, label: string): string | null {
  return viewOption(container, label).getAttribute("aria-checked");
}

async function click(element: Element) {
  await act(async () => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    activeRoot?.render(<WorkspaceGraphBrowser />);
  });
}

async function change(element: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(element, value);
    element.dispatchEvent(new Event("change", { bubbles: true }));
    activeRoot?.render(<WorkspaceGraphBrowser />);
  });
}

beforeEach(() => {
  browserState.push.mockReset();
  browserState.replace.mockReset();
  browserState.replace.mockImplementation(landWrite);
  browserState.mutate.mockClear();
  browserState.data = { projects: [] };
  browserState.error = undefined;
  browserState.isLoading = false;
  browserState.landWrites = true;
  browserState.pathname = "/workspaces/atlas/projects";
  browserState.search = "";
  browserState.workspace = {
    id: "workspace-atlas",
    name: "Atlas",
    slug: "atlas",
    kind: "shared",
    role: "editor",
    capabilities: ["view_project", "create_project"],
  };
  apiMocks.useMyProjects.mockImplementation(() => ({
    data: browserState.data,
    error: browserState.error,
    isLoading: browserState.isLoading,
    mutate: browserState.mutate,
  }));
  apiMocks.useProjectSummaryRefresh.mockReturnValue(async () => undefined);
});

afterEach(async () => {
  activeRoot = null;
  for (const root of roots.splice(0)) {
    await act(async () => root.unmount());
  }
  document.body.replaceChildren();
});

describe("workspace graph browser", () => {
  it("hides Trash without the delete capability", async () => {
    const container = await renderBrowser();

    expect(container.querySelector('[aria-label="Trash"]')).toBeNull();
  });

  it("restores a project from workspace trash and refreshes the browser", async () => {
    browserState.workspace = {
      ...browserState.workspace,
      role: "owner",
      capabilities: ["view_project", "delete_project"],
    };
    apiMocks.listProjectTrash.mockResolvedValue({
      projects: [project("lost", "Field notes")],
    });
    const container = await renderBrowser();

    await act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Trash"]')!
        .click(),
    );

    expect(document.body.textContent).toContain("Field notes");

    await act(async () => button(document.body, "Restore").click());

    expect(apiMocks.restoreProjectFromTrash).toHaveBeenCalledWith(
      "workspace-atlas",
      "lost",
    );
    expect(browserState.mutate).toHaveBeenCalled();
    expect(container.textContent).toContain("Restored");
  });

  it("lists only the active workspace's projects, linked to their frame", async () => {
    browserState.data = {
      projects: [
        project("project-1", "Parish register"),
        project("project-2", "Elsewhere", undefined, {
          location: { id: "other", kind: "shared", name: "B", slug: "b" },
        }),
      ],
    };
    const container = await renderBrowser();

    expect(rowTitles(container)).toEqual(["Parish register"]);
    expect(rowLinks(container)[0]?.getAttribute("href")).toBe(
      "/workspaces/atlas/projects/project-1",
    );
    expect(rowLinks(container)[0]?.textContent).toContain("1 graph · 3 steps");
    expect(document.title).toBe("Projects · Atlas — Grafy");
  });

  it("orders Recent by last opened and keeps archived projects to Archived", async () => {
    browserState.data = {
      projects: [
        project("p-edit", "Edited", "2026-08-09T10:00:00Z"),
        project("p-open", "Opened", "2026-08-01T10:00:00Z", {
          last_opened_at: "2026-08-10T10:00:00Z",
        }),
        project("p-arch", "Shelved", undefined, { archived: true }),
      ],
    };
    const container = await renderBrowser();
    expect(rowTitles(container)).toEqual(["Opened", "Edited"]);

    await setUrl("?view=archived");
    expect(rowTitles(container)).toEqual(["Shelved"]);
    expect(viewChecked(container, "Archived")).toBe("true");
  });

  it.each([true, false])(
    "exposes the Project star state (%s)",
    async (starred) => {
      browserState.data = {
        projects: [project("p", "Census", undefined, { starred })],
      };

      const container = await renderBrowser();

      const star = container.querySelector("[data-project-row] button");
      expect(star?.getAttribute("aria-pressed")).toBe(String(starred));
    },
  );

  it("stars a row from its star button and from S", async () => {
    browserState.data = { projects: [project("project-1", "Census")] };
    const container = await renderBrowser();

    await click(container.querySelector('[aria-label="Star Census"]')!);
    expect(apiMocks.starProject).toHaveBeenCalledWith(
      "workspace-atlas",
      "project-1",
      true,
    );

    const row = container.querySelector<HTMLElement>("[data-project-row]")!;
    await act(async () => {
      row.dispatchEvent(
        new KeyboardEvent("keydown", { key: "s", bubbles: true }),
      );
    });
    expect(apiMocks.starProject).toHaveBeenCalledTimes(2);
  });

  it("searches project names and distinguishes no results from an empty workspace", async () => {
    browserState.data = { projects: [project("project-1", "Invoice intake")] };
    const container = await renderBrowser();

    await change(searchInput(container), "missing");
    expect(container.textContent).toContain("No projects match “missing”.");
    expect(container.textContent).not.toContain("No projects yet");
  });

  it("says a revoked project is gone when a closed room lands here", async () => {
    const container = await renderBrowser("?notice=revoked&view=all");
    expect(container.textContent).toContain(
      "You no longer have access to that project.",
    );
  });

  it("creates a project directly in the active workspace", async () => {
    const container = await renderBrowser();
    await click(button(container, "New project"));
    expect(browserState.push).toHaveBeenCalledWith(
      "/workspaces/atlas/projects/new",
    );
  });

  it("hides New project and Import from a viewer", async () => {
    browserState.workspace = {
      ...browserState.workspace,
      capabilities: ["view_project"],
    };
    browserState.data = { projects: [project("project-1", "Census")] };
    const container = await renderBrowser();
    expect(container.textContent).not.toContain("New project");
    expect(
      container.querySelector('input[aria-label="Project file to import"]'),
    ).toBeNull();
  });

  it("shows skeleton rows, failure with retry, and the empty state", async () => {
    browserState.data = undefined;
    browserState.isLoading = true;
    const loading = await renderBrowser();
    expect(
      loading.querySelectorAll('[aria-label="Loading projects"] ul > li'),
    ).toHaveLength(6);

    browserState.isLoading = false;
    browserState.error = new Error("offline");
    const failed = await renderBrowser();
    expect(failed.textContent).toContain("Projects couldn't be loaded.");
    await click(button(failed, "Try again"));
    expect(browserState.mutate).toHaveBeenCalledOnce();

    browserState.data = { projects: [] };
    browserState.error = undefined;
    const empty = await renderBrowser();
    expect(empty.textContent).toContain("No projects yet.");
  });
});

describe("workspace graph browser address filters", () => {
  beforeEach(() => {
    browserState.data = { projects: INTAKE_PROJECTS };
  });

  it("restores the filters, the controls, and the list from the address", async () => {
    const container = await renderBrowser("?q=invoice&view=all");

    expect(searchInput(container).value).toBe("invoice");
    expect(viewChecked(container, "All")).toBe("true");
    expect(viewChecked(container, "Recent")).toBe("false");
    expect(rowTitles(container)).toEqual([
      "Invoice intake",
      "Invoice archive audit",
    ]);
    expect(container.textContent).toContain("2 projects");
  });

  it("reads a filter it does not offer as the default", async () => {
    const container = await renderBrowser("?view=archive&q=");

    expect(searchInput(container).value).toBe("");
    expect(viewChecked(container, "Recent")).toBe("true");
    expect(rowTitles(container)).toEqual([
      "Invoice intake",
      "Invoice archive audit",
      "Nightly sync",
    ]);
    expect(browserState.replace).not.toHaveBeenCalled();
  });

  it("commits the search text to the address instead of holding it locally", async () => {
    const container = await renderBrowser();
    const input = searchInput(container);

    await change(input, "nightly");

    expect(lastWrite()).toBe("/workspaces/atlas/projects?q=nightly");
    expect(input.value).toBe("nightly");
    expect(rowTitles(container)).toEqual(["Nightly sync"]);
  });

  it("omits defaults and keeps parameters this browser does not own", async () => {
    const container = await renderBrowser("?utm_source=email");
    const input = searchInput(container);

    await change(input, "invoice");
    expect(lastWrite()).toBe(
      "/workspaces/atlas/projects?utm_source=email&q=invoice",
    );

    await change(input, "");
    expect(lastWrite()).toBe("/workspaces/atlas/projects?utm_source=email");
    expect(rowTitles(container)).toHaveLength(3);
  });

  it("commits the view choice and takes it back out of the address", async () => {
    browserState.data = {
      projects: Array.from({ length: 9 }, (_, index) =>
        project(`project-${index}`, `Project ${index}`),
      ),
    };
    const container = await renderBrowser();

    await click(viewOption(container, "All"));
    expect(lastWrite()).toBe("/workspaces/atlas/projects?view=all");
    expect(viewChecked(container, "All")).toBe("true");

    await click(viewOption(container, "Recent"));
    expect(lastWrite()).toBe("/workspaces/atlas/projects");
    expect(viewChecked(container, "Recent")).toBe("true");
  });

  it("clears the address through the empty state's own action", async () => {
    const container = await renderBrowser("?q=missing");
    expect(container.textContent).toContain("No projects match “missing”.");

    await click(button(container, "Clear search"));

    expect(lastWrite()).toBe("/workspaces/atlas/projects");
    expect(searchInput(container).value).toBe("");
    expect(rowTitles(container)).toHaveLength(3);
  });

  it("keeps a keystroke the address has not absorbed yet", async () => {
    browserState.landWrites = false;
    const container = await renderBrowser();
    const input = searchInput(container);

    await change(input, "in");
    expect(lastWrite()).toBe("/workspaces/atlas/projects?q=in");
    await change(input, "inv");
    expect(lastWrite()).toBe("/workspaces/atlas/projects?q=inv");

    // The first write is the one that finally reaches the address. The field
    // holds the second keystroke and the list describes the address, and
    // neither is dragged back to the word that was typed past.
    await setUrl("?q=in");
    expect(input.value).toBe("inv");
    expect(rowTitles(container)).toEqual([
      "Invoice intake",
      "Invoice archive audit",
    ]);
    expect(replaceCalls()).toEqual([
      "/workspaces/atlas/projects?q=in",
      "/workspaces/atlas/projects?q=inv",
    ]);

    await setUrl("?q=inv");
    expect(input.value).toBe("inv");
    expect(rowTitles(container)).toEqual([
      "Invoice intake",
      "Invoice archive audit",
    ]);
    expect(replaceCalls()).toHaveLength(2);
  });

  it("writes the field when a control changes the filter it holds", async () => {
    browserState.landWrites = false;
    const container = await renderBrowser();
    const input = searchInput(container);

    await change(input, "nightly");
    await click(viewOption(container, "All"));

    // A view change carries the search this page asked for, not the one the
    // address has reached, and the field keeps what the person typed.
    expect(lastWrite()).toBe("/workspaces/atlas/projects?q=nightly&view=all");
    expect(input.value).toBe("nightly");
  });

  it("gives the address the last word when history moves it", async () => {
    const container = await renderBrowser("?q=nightly");
    expect(searchInput(container).value).toBe("nightly");

    // Back, then Forward: neither is a write this page made.
    await setUrl("");
    expect(searchInput(container).value).toBe("");
    expect(rowTitles(container)).toHaveLength(3);

    await setUrl("?q=nightly&view=all");
    expect(searchInput(container).value).toBe("nightly");
    expect(viewChecked(container, "All")).toBe("true");
    expect(browserState.replace).not.toHaveBeenCalled();
  });

  it("shows an error notice when importing invalid JSON", async () => {
    const container = await renderBrowser();
    const fileInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Project file to import"]',
    );
    expect(fileInput).not.toBeNull();
    const badFile = new File(["{not-valid-json"], "broken.json", {
      type: "application/json",
    });
    Object.defineProperty(badFile, "text", {
      value: () => Promise.resolve("{not-valid-json"),
    });
    Object.defineProperty(fileInput!, "files", {
      value: [badFile],
      configurable: true,
    });

    await act(async () => {
      fileInput!.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(apiMocks.importProject).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "The selected file is not valid JSON.",
    );
  });

  it("imports a valid portable project JSON and navigates on clean success", async () => {
    apiMocks.importProject.mockResolvedValue({
      project: {
        id: "project-imported",
        name: "Imported pipeline",
        created_at: "2026-11-25T10:00:00Z",
        updated_at: "2026-11-25T10:00:00Z",
      },
      warnings: [],
    });
    const container = await renderBrowser();
    const fileInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Project file to import"]',
    );
    const payload = JSON.stringify({
      format: "grafy.project",
      format_version: 2,
      name: "Imported pipeline",
      document: { graphs: [] },
    });
    const validFile = new File([payload], "pipeline.grafy.json", {
      type: "application/json",
    });
    Object.defineProperty(validFile, "text", {
      value: () => Promise.resolve(payload),
    });
    Object.defineProperty(fileInput!, "files", {
      value: [validFile],
      configurable: true,
    });

    await act(async () => {
      fileInput!.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(apiMocks.importProject).toHaveBeenCalledWith(
      "workspace-atlas",
      expect.objectContaining({
        format: "grafy.project",
        format_version: 2,
        name: "Imported pipeline",
      }),
    );
    expect(browserState.push).toHaveBeenCalledWith(
      "/workspaces/atlas/projects/project-imported",
    );
  });

  it("surfaces import warnings and offers an action to open the imported project", async () => {
    apiMocks.importProject.mockResolvedValue({
      project: {
        id: "project-warned",
        name: "Warned pipeline",
        created_at: "2026-11-25T10:00:00Z",
        updated_at: "2026-11-25T10:00:00Z",
      },
      warnings: [
        {
          code: "unknown_operator",
          message: "Operator custom.missing@1 is not installed.",
          graph_id: "main",
          node_id: "n1",
          operator_id: "custom.missing",
          operator_version: 1,
          agent_id: null,
        },
      ],
    });
    const container = await renderBrowser();
    const fileInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Project file to import"]',
    );
    const payload = JSON.stringify({
      format: "grafy.project",
      format_version: 2,
      name: "Warned pipeline",
      document: { graphs: [] },
    });
    const validFile = new File([payload], "warned.grafy.json", {
      type: "application/json",
    });
    Object.defineProperty(validFile, "text", {
      value: () => Promise.resolve(payload),
    });
    Object.defineProperty(fileInput!, "files", {
      value: [validFile],
      configurable: true,
    });

    await act(async () => {
      fileInput!.dispatchEvent(new Event("change", { bubbles: true }));
    });

    expect(browserState.push).not.toHaveBeenCalled();
    expect(container.textContent).toContain(
      "Operator custom.missing@1 is not installed.",
    );
    await click(button(container, "Open project"));
    expect(browserState.push).toHaveBeenCalledWith(
      "/workspaces/atlas/projects/project-warned",
    );
  });
});

it.each([
  { ctrlKey: true },
  { metaKey: true },
  { altKey: true },
  { shiftKey: true },
  { repeat: true },
  { isComposing: true },
])("leaves modified or composing S alone (%o)", async (options) => {
  browserState.data = { projects: [project("a", "One")] };
  const container = await renderBrowser();
  const row = container.querySelector<HTMLElement>("[data-project-row]")!;
  const event = new KeyboardEvent("keydown", {
    key: "s",
    bubbles: true,
    cancelable: true,
    ...options,
  });
  apiMocks.starProject.mockClear();

  await act(async () => {
    row.dispatchEvent(event);
  });

  expect(event.defaultPrevented).toBe(false);
  expect(apiMocks.starProject).not.toHaveBeenCalled();
});

it.each([{ key: "." }, { key: "F10", shiftKey: true }, { key: "ContextMenu" }])(
  "opens a row menu via $key with one tab stop across 100 projects",
  async (options) => {
    browserState.data = {
      projects: Array.from({ length: 100 }, (_, i) =>
        project(String(i), String(i)),
      ),
    };
    const container = await renderBrowser();
    const list = container.querySelector<HTMLElement>(
      'ul[aria-label="Projects"]',
    )!;
    const stops = Array.from(
      list.querySelectorAll<HTMLElement>("li,button,a"),
    ).filter((el) => el.tabIndex === 0);

    await act(async () => {
      stops[0]!.dispatchEvent(
        new KeyboardEvent("keydown", { ...options, bubbles: true }),
      );
    });

    expect(stops).toHaveLength(1);
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  },
);

it.each([
  ["a", "b"],
  ["b", "c"],
  ["c", "b"],
])("moves focus when project %s disappears", async (id, next) => {
  const projects = [
    project("a", "One"),
    project("b", "Two"),
    project("c", "Three"),
  ];
  browserState.data = { projects };
  const container = await renderBrowser();
  act(() =>
    container.querySelector<HTMLElement>(`[data-project-row="${id}"]`)!.focus(),
  );

  browserState.data = { projects: projects.filter((item) => item.id !== id) };
  await rerender();

  expect(document.activeElement).toBe(
    container.querySelector(`[data-project-row="${next}"]`),
  );
  expect((document.activeElement as HTMLElement).tabIndex).toBe(0);
});

it("focuses search when the last starred project leaves the list", async () => {
  browserState.data = {
    projects: [project("a", "One", undefined, { starred: true })],
  };
  const container = await renderBrowser("?view=starred");
  act(() =>
    container.querySelector<HTMLElement>("[data-project-row]")!.focus(),
  );

  browserState.data = { projects: [project("a", "One")] };
  await rerender();

  expect(document.activeElement).toBe(searchInput(container));
});

it("keeps the name, metadata and action slots while loading", async () => {
  browserState.data = undefined;
  browserState.isLoading = true;

  const container = await renderBrowser();

  const row = container.querySelector('[aria-label="Loading projects"] li')!;
  expect(row.children).toHaveLength(3);
  expect(row.children[1]?.querySelector(".meta")).not.toBeNull();
});

it("leaves cached Trash rows available with a retry after revalidation fails", async () => {
  browserState.workspace = {
    ...browserState.workspace,
    id: "stale-trash",
    capabilities: ["view_project", "delete_project"],
  };
  await mutate(
    ["project-trash", "stale-trash"],
    { projects: [project("stale", "Field notes")] },
    { revalidate: false },
  );
  apiMocks.listProjectTrash
    .mockRejectedValueOnce(new Error("offline"))
    .mockResolvedValue({ projects: [] });
  const container = await renderBrowser();

  await act(async () =>
    container.querySelector<HTMLButtonElement>('[aria-label="Trash"]')!.click(),
  );

  expect(document.body.textContent).toContain("Field notes");
  await vi.waitFor(() =>
    expect(document.body.textContent).toContain("Try again"),
  );
  const retry = button(document.body, "Try again");

  await act(async () => retry.click());

  expect(document.body.textContent).not.toContain("Field notes");
});

it("keeps the Project name in the rename form through the exit transition", async () => {
  browserState.workspace = {
    ...browserState.workspace,
    capabilities: ["view_project", "edit_project"],
  };
  browserState.data = { projects: [project("a", "Atlas notes")] };
  const container = await renderBrowser();
  const row = container.querySelector<HTMLElement>("[data-project-row]")!;
  await act(async () => {
    row.focus();
    row.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F2", bubbles: true }),
    );
  });
  const popup = document.querySelector<HTMLElement>('[role="dialog"]')!;
  const exit = Promise.withResolvers<void>();
  Object.assign(popup, { getAnimations: () => [{ finished: exit.promise }] });
  const cancel = button(popup, "Cancel");

  await act(async () => cancel.click());

  expect(popup.isConnected).toBe(true);
  expect(popup.querySelector("input")?.value).toBe("Atlas notes");
  exit.resolve();
});
