// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import type { CollaborativeHead } from "@/lib/api";
import { renderHook } from "../test/renderHook";
import type { SavedPresentationView } from "./stage/stage-views-adapter";
import { useSharedViewLink } from "./useSharedViewLink";

afterEach(() => window.history.replaceState(null, "", "/"));

function saved(id: string, title: string): SavedPresentationView {
  return {
    id,
    title,
    root: { kind: "leaf", pane_id: "one" },
    panes: [{ id: "one", source: { kind: "node", node_id: "transcription" } }],
    coordinator_kind: "none",
  };
}

const main = [saved("view-map", "Main map")];
const clean = [
  saved("view-map", "Second map"),
  saved("view-register", "Register"),
];

function renderLink(props: Parameters<typeof useSharedViewLink>[0]) {
  return renderHook(useSharedViewLink, props);
}

function options() {
  const projectHead: CollaborativeHead = {
    project_id: "p",
    name: "Register",
    room_epoch: "one",
    collaboration_sequence: 4,
    checkpoint_sequence: 1,
    checkpoint_revision: 1,
    updated_at: "2026-10-10T12:00:00Z",
    document: {
      schema_version: 8,
      graphs: ["main", "clean"].map((id) => ({
        id,
        name: id,
        color: "#475569",
      })),
      nodes: [],
      edges: [],
      origins: [],
      cards: [],
      bindings: [],
      notes: [],
      views: [...main, ...clean],
    },
  };
  return {
    savedViews: main,
    requestedViewId: null,
    requestedGraphId: null,
    canvasReady: true,
    useMode: false,
    projectId: "p",
    projectHead,
    workspaceName: "Research",
    canvas: null,
    loading: false,
    focusGraph: vi.fn(),
    onManualCopy: vi.fn(),
    notify: vi.fn(),
  };
}

it("consumes a graph-only arrival once, including a reload of the main canvas", async () => {
  window.history.replaceState(null, "", "/projects/p?graph=main");
  const input = options();
  const rendered = await renderLink(input);
  expect(input.focusGraph).toHaveBeenCalledWith("main");
  await rendered.rerender({ ...input, requestedGraphId: "clean" });
  expect(input.focusGraph).toHaveBeenCalledOnce();
  expect(window.location.search).toBe("?graph=main");
});

it("finds a unique owner across the project, keeps the request while loading, and copies a Use link", async () => {
  window.history.replaceState(
    null,
    "",
    "/projects/p?view=view-register&mode=use",
  );
  const input = {
    ...options(),
    requestedViewId: "view-register",
    useMode: true,
    savedViews: clean,
  };
  const rendered = await renderLink({
    ...input,
    projectHead: null,
  });
  expect(rendered.result.current.viewStatus).toBe("pending");
  expect(input.focusGraph).not.toHaveBeenCalled();
  await rendered.rerender({ ...input, canvasReady: false });
  expect(input.focusGraph).not.toHaveBeenCalled();
  await rendered.rerender(input);
  expect(rendered.result.current.viewStatus).toBe("ready");
  expect(rendered.result.current.viewTarget).toEqual({
    viewId: "view-register",
    title: "Register",
  });
  rendered.result.current.copyViewLink?.();
  expect(input.onManualCopy).toHaveBeenCalledWith(
    `${window.location.origin}/projects/p?view=view-register&mode=use`,
  );
  expect(input.focusGraph).not.toHaveBeenCalled();
});

it("uses the current local views, including a rename or a deletion ahead of the head", async () => {
  const input = {
    ...options(),
    savedViews: [saved("view-sheet", "New sheet")],
  };
  const rendered = await renderLink(input);
  expect(
    rendered.result.current.projectViews.map(({ title }) => title),
  ).toEqual(["New sheet"]);
  await rendered.rerender({ ...input, savedViews: [] });
  expect(
    rendered.result.current.projectViews.map(({ title }) => title),
  ).toEqual([]);
});

it("opens a View by id and never falls back to a different definition", async () => {
  window.history.replaceState(null, "", "/projects/p?view=view-map&mode=use");
  const input = { ...options(), requestedViewId: "view-map", useMode: true };
  const rendered = await renderLink(input);
  expect(rendered.result.current.viewStatus).toBe("ready");
  expect(rendered.result.current.viewTarget?.title).toBe("Main map");
  expect(input.focusGraph).not.toHaveBeenCalled();
  expect(window.location.search).toBe("?view=view-map&mode=use");
  await rendered.rerender({ ...input, requestedViewId: "deleted" });
  expect(rendered.result.current.viewStatus).toBe("missing");
  expect(rendered.result.current.copyViewLink).toBeNull();
  await rendered.rerender({ ...input, requestedViewId: null });
  expect(rendered.result.current.viewStatus).toBe("missing");
  expect(input.focusGraph).not.toHaveBeenCalled();
});

it("handles an in-project navigation after arrival without bouncing back on close", async () => {
  window.history.replaceState(null, "", "/projects/p?graph=main");
  const input = options();
  const rendered = await renderLink(input);
  expect(input.focusGraph).toHaveBeenCalledWith("main");
  const route = {
    ...input,
    requestedGraphId: "clean",
    requestedViewId: "view-map",
  };
  window.history.replaceState(
    null,
    "",
    "/projects/p?graph=clean&view=view-map",
  );
  await rendered.rerender(route);
  expect(rendered.result.current.viewStatus).toBe("ready");
  await rendered.rerender({
    ...route,
    savedViews: clean,
  });
  expect(rendered.result.current.viewStatus).toBe("ready");
  await rendered.rerender(route);
  expect(input.focusGraph).toHaveBeenCalledOnce();
  window.history.replaceState(null, "", "/projects/p?graph=main");
  await rendered.rerender(input);
  expect(rendered.result.current.viewStatus).toBe("none");
});
