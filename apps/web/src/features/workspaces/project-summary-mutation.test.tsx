// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, expect, it, vi } from "vitest";

import {
  ALL_PROJECTS_KEY,
  useMyProjects,
  useProjectSummaryRefresh,
  useWorkspaceProjects,
  workspaceProjectsKey,
} from "@/hooks/use-api";
import type { ProjectBrowserItem, Workspace } from "@/lib/api/contract";
import { useProjectActions } from "./project-action-dialogs";

const remote = vi.hoisted(() => ({
  setProjectStarred: vi.fn(),
  copyProjectRemote: vi.fn(),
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
const fetcher = vi.fn();
const onChanged = vi.fn();
const notify = vi.fn();
let root: Root;

function Harness({ refreshOnChange }: { refreshOnChange: boolean }) {
  const refresh = useProjectSummaryRefresh();
  const { data } = useMyProjects();
  const { data: summaries } = useWorkspaceProjects(workspace.id);
  const { act: perform, dialogs } = useProjectActions({
    workspace,
    workspaces: [workspace],
    onChanged: refreshOnChange ? () => refresh(workspace.id) : onChanged,
    notify,
    onOpen: vi.fn(),
  });
  return (
    <>
      <button onClick={() => refresh(workspace.id)}>Refresh</button>
      {data?.projects.map((row) => (
        <div key={row.id} data-row={row.id}>
          <span>{row.name}</span>
          <button onClick={() => perform("star", row)}>
            {row.starred ? "Unstar" : "Star"}
          </button>
          <button onClick={() => perform("archive", row)}>
            {row.archived ? "Restore" : "Archive"}
          </button>
          <button onClick={() => perform("duplicate", row)}>Duplicate</button>
          <button onClick={() => perform("rename", row)}>Rename…</button>
          <button onClick={() => perform("delete", row)}>Delete…</button>
        </div>
      ))}
      <output>{summaries?.projects.map((item) => item.name).join(", ")}</output>
      {dialogs}
    </>
  );
}

function mount({ refreshOnChange = false } = {}) {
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
  const render = (key: string) =>
    act(() =>
      root.render(
        <SWRConfig
          value={{
            provider: () => cache,
            revalidateOnMount: false,
            fetcher,
            shouldRetryOnError: false,
          }}
        >
          <Harness key={key} refreshOnChange={refreshOnChange} />
        </SWRConfig>,
      ),
    );
  render("list");
  return render;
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

it("alternates three Star clicks while the first write is still pending", async () => {
  const first = Promise.withResolvers<void>();
  remote.setProjectStarred
    .mockReturnValueOnce(first.promise)
    .mockResolvedValue(undefined);
  mount();

  await act(async () => button("Star").click());
  await act(async () => button("Unstar").click());
  await act(async () => button("Star").click());

  expect(remote.setProjectStarred).toHaveBeenCalledOnce();
  expect(button("Unstar")).toBeTruthy();

  await act(async () => first.resolve());

  expect(remote.setProjectStarred.mock.calls.map((call) => call[2])).toEqual([
    true,
    false,
    true,
  ]);
  expect(button("Unstar")).toBeTruthy();
  expect(onChanged).toHaveBeenCalledOnce();
});

it("retries a rejected Star from the visible row while Rename is pending", async () => {
  const star = Promise.withResolvers<void>();
  const rename = Promise.withResolvers<void>();
  remote.setProjectStarred
    .mockReturnValueOnce(star.promise)
    .mockResolvedValueOnce(undefined);
  remote.renameProjectRemote.mockReturnValueOnce(rename.promise);
  mount();
  await act(async () => button("Star").click());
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

  await act(async () => star.reject(new Error("denied")));

  expect(remote.renameProjectRemote).toHaveBeenCalledOnce();
  expect(button("Star")).toBeTruthy();

  await act(async () => button("Star").click());

  expect(button("Unstar")).toBeTruthy();
  expect(remote.setProjectStarred).toHaveBeenCalledOnce();

  await act(async () => rename.resolve());

  expect(remote.setProjectStarred.mock.calls.map((call) => call[2])).toEqual([
    true,
    true,
  ]);
  expect(button("Unstar")).toBeTruthy();
  expect(document.querySelector('[data-row="p"] span')?.textContent).toBe(
    "New name",
  );
});

it("keeps the last Star after remounting during an Unstar", async () => {
  const unstar = Promise.withResolvers<void>();
  let starred = false;
  remote.setProjectStarred.mockImplementation(async (_workspace, _id, next) => {
    if (!next) await unstar.promise;
    starred = next;
  });
  fetcher.mockImplementation(async () => ({
    projects: [{ ...project, starred }, other],
  }));
  const remount = mount({ refreshOnChange: true });
  await act(async () => button("Star").click());
  await act(async () => button("Unstar").click());

  remount("workbench");
  await act(async () => button("Star").click());
  await act(async () => unstar.resolve());

  expect(starred).toBe(true);
  expect(button("Unstar")).toBeTruthy();
});

it("shows a duplicate while an unrelated Star is still pending", async () => {
  const star = Promise.withResolvers<void>();
  const copy = { ...other, id: "copy", name: "Notes copy" };
  remote.setProjectStarred.mockReturnValueOnce(star.promise);
  remote.copyProjectRemote.mockResolvedValueOnce(copy);
  fetcher.mockResolvedValue({ projects: [project, other, copy] });
  mount({ refreshOnChange: true });
  await act(async () => button("Star").click());

  await act(async () => button("Duplicate", '[data-row="q"]').click());

  expect(button("Unstar")).toBeTruthy();
  expect(notify).toHaveBeenCalledWith(
    expect.objectContaining({ tone: "success" }),
  );
  expect(document.querySelector('[data-row="copy"] span')?.textContent).toBe(
    copy.name,
  );
  expect(document.querySelector("output")?.textContent).toContain(copy.name);

  fetcher.mockResolvedValue({
    projects: [{ ...project, starred: true }, other, copy],
  });
  await act(async () => star.resolve());

  expect(button("Unstar")).toBeTruthy();
  expect(document.querySelector('[data-row="copy"] span')?.textContent).toBe(
    copy.name,
  );
});

it("shows a copy when Star starts during the Duplicate refresh", async () => {
  const star = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<{ projects: ProjectBrowserItem[] }>();
  const copy = { ...other, id: "copy", name: "Notes copy" };
  remote.setProjectStarred.mockReturnValueOnce(star.promise);
  remote.copyProjectRemote.mockResolvedValueOnce(copy);
  fetcher.mockReturnValue(refresh.promise);
  mount({ refreshOnChange: true });

  await act(async () => button("Duplicate", '[data-row="q"]').click());

  expect(fetcher).toHaveBeenCalledWith(ALL_PROJECTS_KEY);

  await act(async () => button("Star").click());
  await act(async () => refresh.resolve({ projects: [project, other, copy] }));

  expect(document.querySelector("output")?.textContent).toContain(copy.name);
  expect(document.querySelector('[data-row="copy"] span')?.textContent).toBe(
    copy.name,
  );
  expect(button("Unstar")).toBeTruthy();

  await act(async () => star.reject(new Error("denied")));

  expect(button("Star")).toBeTruthy();
  expect(document.querySelector('[data-row="copy"] span')?.textContent).toBe(
    copy.name,
  );
});

it("keeps a Duplicate refresh visible when one of two Stars finishes during it", async () => {
  const star = Promise.withResolvers<void>();
  const refresh = Promise.withResolvers<{ projects: ProjectBrowserItem[] }>();
  const copy = { ...other, id: "copy", name: "Notes copy" };
  remote.setProjectStarred
    .mockReturnValueOnce(star.promise)
    .mockResolvedValueOnce(undefined);
  remote.copyProjectRemote.mockResolvedValueOnce(copy);
  fetcher.mockReturnValue(refresh.promise);
  mount({ refreshOnChange: true });
  await act(async () => button("Star").click());
  await act(async () => button("Duplicate", '[data-row="q"]').click());

  fetcher.mockResolvedValue({
    projects: [project, { ...other, starred: true }, copy],
  });
  await act(async () => button("Star", '[data-row="q"]').click());
  await act(async () => refresh.resolve({ projects: [project, other, copy] }));

  expect(document.querySelector('[data-row="copy"] span')?.textContent).toBe(
    copy.name,
  );
  expect(document.querySelector("output")?.textContent).toContain(copy.name);
  expect(button("Unstar", '[data-row="q"]')).toBeTruthy();
  expect(button("Unstar")).toBeTruthy();

  await act(async () => star.reject(new Error("denied")));

  expect(button("Star")).toBeTruthy();
  expect(button("Unstar", '[data-row="q"]')).toBeTruthy();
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

it("keeps a restored Project in both lists when a pending Star finishes offline", async () => {
  const star = Promise.withResolvers<void>();
  remote.setProjectStarred.mockReturnValue(star.promise);
  remote.deleteProjectRemote.mockResolvedValue(undefined);
  mount({ refreshOnChange: true });
  await act(async () => button("Star").click());
  await act(async () => button("Delete…", '[data-row="q"]').click());
  await act(async () => button("Move to Trash", '[role="dialog"]').click());

  expect(document.querySelector('[data-row="q"]')).toBeNull();
  expect(document.querySelector("output")?.textContent).toBe("Census");

  // Restore refreshes both lists, even if the rows match their pre-Trash values.
  fetcher.mockResolvedValue({ projects: [project, other] });
  await act(async () => button("Refresh", "body").click());

  expect(document.querySelector('[data-row="q"] span')?.textContent).toBe(
    "Notes",
  );
  expect(document.querySelector("output")?.textContent).toBe("Census, Notes");
  expect(button("Unstar")).toBeTruthy();

  fetcher.mockRejectedValue(new Error("offline"));
  await act(async () => star.resolve());

  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(document.querySelector('[data-row="q"] span')?.textContent).toBe(
    "Notes",
  );
  expect(document.querySelector("output")?.textContent).toBe("Census, Notes");
  expect(button("Unstar")).toBeTruthy();
});

it("respects a newer list that also omits a Project when Trash is refused", async () => {
  const request = Promise.withResolvers<void>();
  remote.deleteProjectRemote.mockReturnValue(request.promise);
  fetcher.mockResolvedValue({ projects: [{ ...other }] });
  mount();
  await act(async () => button("Delete…").click());
  await act(async () => button("Move to Trash", '[role="dialog"]').click());
  await act(async () => button("Refresh", "body").click());
  expect(fetcher).toHaveBeenCalledTimes(2);

  await act(async () => request.reject(new Error("conflict")));
  fetcher.mockRejectedValue(new Error("offline"));
  await act(async () => button("Refresh", "body").click());

  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(document.querySelector('[data-row="p"]')).toBeNull();
  expect(document.querySelector("output")?.textContent).toBe("Notes");
});

it("restores a refused Trash move without undoing a different Project's Star", async () => {
  const request = Promise.withResolvers<void>();
  remote.deleteProjectRemote.mockReturnValue(request.promise);
  remote.setProjectStarred.mockResolvedValue(undefined);
  mount();
  await act(async () => button("Delete…").click());
  await act(async () => button("Move to Trash", '[role="dialog"]').click());
  await act(async () => button("Star", '[data-row="q"]').click());

  await act(async () => request.reject(new Error("conflict")));

  expect(document.querySelector("[data-row] span")?.textContent).toBe("Census");
  expect(button("Unstar", '[data-row="q"]')).toBeTruthy();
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
