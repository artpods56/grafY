// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

import {
  ALL_PROJECTS_KEY,
  useMyProjects,
  useWorkspaceProjects,
  workspaceProjectsKey,
} from "@/hooks/use-api";
import type { ProjectBrowserItem, Workspace } from "@/lib/api/contract";
import { useProjectActions } from "./project-action-dialogs";

const remote = vi.hoisted(() => ({
  setProjectStarred: vi.fn(),
  setProjectArchived: vi.fn(),
  renameProjectRemote: vi.fn(),
  deleteProjectRemote: vi.fn(),
}));
vi.mock("./project-actions", () => remote);
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const workspace: Workspace = {
  id: "w",
  slug: "atlas",
  name: "Atlas",
  kind: "shared",
  role: "owner",
  capabilities: [],
};
const project: ProjectBrowserItem = {
  id: "p",
  name: "Census",
  location: workspace,
  starred: false,
  archived: false,
  archived_at: null,
  folder: null,
  creator: null,
  last_opened_at: null,
  updated_at: "2026-01-01T00:00:00Z",
  graph_count: 1,
  node_count: 0,
  edge_count: 0,
  draft_pending: false,
  revision: 1,
};
const other = { ...project, id: "q", name: "Notes" };
const onChanged = vi.fn();
const notify = vi.fn();
let root: Root;

function Harness() {
  const { data } = useMyProjects();
  const { data: summaries } = useWorkspaceProjects(workspace.id);
  const { act: perform, dialogs } = useProjectActions({
    workspace,
    workspaces: [workspace],
    onChanged,
    notify,
    onOpen: vi.fn(),
  });
  return (
    <>
      {data?.projects.map((row) => (
        <div key={row.id} data-row={row.id}>
          <span>{row.name}</span>
          <button onClick={() => perform("star", row)}>
            {row.starred ? "Unstar" : "Star"}
          </button>
          <button onClick={() => perform("archive", row)}>
            {row.archived ? "Restore" : "Archive"}
          </button>
          <button onClick={() => perform("rename", row)}>Rename…</button>
          <button onClick={() => perform("delete", row)}>Delete…</button>
        </div>
      ))}
      <output>{summaries?.projects.map((item) => item.name).join(", ")}</output>
      {dialogs}
    </>
  );
}

function mount() {
  const host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  const cache = new Map([
    [ALL_PROJECTS_KEY, { data: { projects: [project, other] } }],
    [
      workspaceProjectsKey(workspace.id),
      { data: { projects: [project, other] } },
    ],
  ]);
  act(() =>
    root.render(
      <SWRConfig value={{ provider: () => cache, revalidateOnMount: false }}>
        <Harness />
      </SWRConfig>,
    ),
  );
}

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  vi.resetAllMocks();
});

function button(label: string, scope = '[data-row="p"]') {
  const item = [
    ...document.querySelectorAll<HTMLButtonElement>(scope + " button"),
  ].find((node) => node.textContent === label);
  if (!item) throw new Error(`Missing ${label}`);
  return item;
}

it("rolls back only the rejected star while another Project succeeds", async () => {
  const first = Promise.withResolvers<void>();
  remote.setProjectStarred
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(undefined);
  mount();

  await act(async () => button("Star").click());
  await act(async () => button("Star", '[data-row="q"]').click());

  expect(button("Unstar")).toBeTruthy();
  expect(onChanged).not.toHaveBeenCalled();

  await act(async () => first.reject(new Error("denied")));

  expect(button("Star")).toBeTruthy();
  expect(button("Unstar", '[data-row="q"]')).toBeTruthy();
  expect(onChanged).toHaveBeenCalledOnce();
  expect(notify).toHaveBeenCalledWith({ tone: "error", message: "denied" });
});

it("serializes a second star intent against the optimistic row", async () => {
  const first = Promise.withResolvers<void>();
  remote.setProjectStarred
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(undefined);
  mount();
  await act(async () => button("Star").click());

  await act(async () => button("Unstar").click());

  expect(remote.setProjectStarred).toHaveBeenCalledExactlyOnceWith(
    "w",
    "p",
    true,
  );

  await act(async () => first.resolve());

  expect(remote.setProjectStarred).toHaveBeenLastCalledWith("w", "p", false);
  expect(button("Star")).toBeTruthy();
  expect(onChanged).toHaveBeenCalledOnce();
});

it("reverts archive on refusal", async () => {
  const request = Promise.withResolvers<void>();
  remote.setProjectArchived.mockReturnValue(request.promise);
  mount();

  await act(async () => button("Archive").click());

  expect(button("Restore")).toBeTruthy();

  await act(async () => request.reject(new Error("denied")));

  expect(button("Archive")).toBeTruthy();
});

it("restores both project names when a rename is denied", async () => {
  const request = Promise.withResolvers<void>();
  remote.renameProjectRemote.mockReturnValue(request.promise);
  mount();
  await act(async () => button("Rename…").click());
  const input = document.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "New name");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  await act(async () => button("Rename", '[role="dialog"]').click());

  expect(document.querySelector('[data-row="p"] span')?.textContent).toBe(
    "New name",
  );
  expect(document.querySelector("output")?.textContent).toBe("New name, Notes");

  await act(async () => request.reject(new Error("conflict")));

  expect(document.querySelector('[data-row="p"] span')?.textContent).toBe(
    "Census",
  );
  expect(document.querySelector("output")?.textContent).toBe("Census, Notes");
});

it("restores a refused Trash move in both lists at its original position", async () => {
  const request = Promise.withResolvers<void>();
  remote.deleteProjectRemote.mockReturnValue(request.promise);
  mount();
  await act(async () => button("Delete…").click());

  await act(async () => button("Move to Trash", '[role="dialog"]').click());

  expect(document.querySelector('[data-row="p"]')).toBeNull();
  expect(document.querySelector("output")?.textContent).toBe("Notes");

  await act(async () => request.reject(new Error("conflict")));

  expect(document.querySelector("[data-row] span")?.textContent).toBe("Census");
  expect(document.querySelector("output")?.textContent).toBe("Census, Notes");
});
