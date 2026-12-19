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
      graphs: ["main", "clean"].map((id) => ({
        id,
        name: id,
        document: {
          schema_version: 7,
          nodes: [],
          edges: [],
          agents: [],
          origins: [],
          presentation: {
            views: id === "main" ? main : clean,
            viewers: [],
            links: [],
            bindings: [],
            annotations: [],
          },
        },
      })),
    },
  };
  return {
    savedViews: main,
    requestedViewId: null,
    requestedGraphId: null,
    canSwitchGraph: true,
    useMode: false,
    projectId: "p",
    projectHead,
    workspaceName: "Research",
    canvas: null,
    openGraphId: "main",
    loading: false,
    openGraph: vi.fn(),
    onManualCopy: vi.fn(),
    notify: vi.fn(),
  };
}

it("consumes a graph-only arrival once, including a reload of the main canvas", async () => {
  window.history.replaceState(null, "", "/projects/p?graph=main");
  const input = options();
  const rendered = await renderLink(input);
  await rendered.rerender({ ...input, openGraphId: "clean" });
  expect(input.openGraph).not.toHaveBeenCalled();
  expect(window.location.search).toBe("?graph=clean");
  await rendered.rerender(input);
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
  };
  const rendered = await renderLink({
    ...input,
    projectHead: null,
  });
  expect(rendered.result.current.viewStatus).toBe("pending");
  expect(input.openGraph).not.toHaveBeenCalled();
  await rendered.rerender({ ...input, canSwitchGraph: false });
  expect(input.openGraph).not.toHaveBeenCalled();
  await rendered.rerender(input);
  expect(input.openGraph).toHaveBeenCalledWith("clean");
  expect(rendered.result.current.viewStatus).toBe("pending");
  expect(window.location.search).toBe("?view=view-register&mode=use");
  await rendered.rerender({
    ...input,
    openGraphId: "clean",
    savedViews: clean,
  });
  expect(rendered.result.current.viewStatus).toBe("ready");
  expect(rendered.result.current.viewTarget).toEqual({
    graphId: "clean",
    graphName: "clean",
    viewId: "view-register",
    title: "Register",
  });
  expect(new URLSearchParams(window.location.search).get("graph")).toBe(
    "clean",
  );
  rendered.result.current.copyViewLink?.();
  expect(input.onManualCopy).toHaveBeenCalledWith(
    `${window.location.origin}/projects/p?graph=clean&view=view-register&mode=use`,
  );
  expect(input.openGraph).toHaveBeenCalledOnce();
});

it("uses the current local views, including a rename or a deletion ahead of the head", async () => {
  const input = {
    ...options(),
    savedViews: [saved("view-sheet", "New sheet")],
  };
  const rendered = await renderLink(input);
  expect(
    rendered.result.current.projectViews.map(({ title }) => title),
  ).toEqual(["New sheet", "Second map", "Register"]);
  await rendered.rerender({ ...input, savedViews: [] });
  expect(
    rendered.result.current.projectViews.map(({ title }) => title),
  ).toEqual(["Second map", "Register"]);
});

it("requires the owner for duplicate ids and never falls back to a different definition", async () => {
  window.history.replaceState(null, "", "/projects/p?view=view-map&mode=use");
  const input = { ...options(), requestedViewId: "view-map", useMode: true };
  const rendered = await renderLink(input);
  expect(rendered.result.current.viewStatus).toBe("ambiguous");
  expect(rendered.result.current.viewTarget).toBeNull();
  expect(input.openGraph).not.toHaveBeenCalled();
  expect(window.location.search).toBe("?view=view-map&mode=use");
  await rendered.rerender({ ...input, requestedGraphId: "deleted" });
  expect(rendered.result.current.viewStatus).toBe("missing");
  expect(rendered.result.current.copyViewLink).toBeNull();
  await rendered.rerender({ ...input, requestedViewId: null });
  expect(rendered.result.current.viewStatus).toBe("missing");
  expect(input.openGraph).not.toHaveBeenCalled();
  await rendered.rerender({ ...input, requestedGraphId: "clean" });
  expect(input.openGraph).toHaveBeenCalledWith("clean");
  expect(rendered.result.current.viewTarget?.title).toBe("Second map");
});

it("handles an in-project navigation after arrival without bouncing back on close", async () => {
  window.history.replaceState(null, "", "/projects/p?graph=main");
  const input = options();
  const rendered = await renderLink(input);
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
  expect(input.openGraph).toHaveBeenCalledWith("clean");
  await rendered.rerender({
    ...route,
    openGraphId: "clean",
    savedViews: clean,
  });
  expect(rendered.result.current.viewStatus).toBe("ready");
  // The graph switch renders first, then the Stage closes the old URL.
  await rendered.rerender(route);
  expect(input.openGraph).toHaveBeenCalledOnce();
  window.history.replaceState(null, "", "/projects/p?graph=main");
  await rendered.rerender(input);
  expect(rendered.result.current.viewStatus).toBe("none");
});
