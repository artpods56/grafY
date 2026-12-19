// @vitest-environment jsdom

import { afterEach, expect, it, vi } from "vitest";
import type { CollaborativeHead } from "@/lib/api";
import { renderHook } from "../test/renderHook";
import { useSharedViewLink } from "./useSharedViewLink";

afterEach(() => window.history.replaceState(null, "", "/"));

it("consumes a graph-only arrival once, including a reload of the main canvas", async () => {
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
            views: [],
            viewers: [],
            links: [],
            bindings: [],
            annotations: [],
          },
        },
      })),
    },
  };
  window.history.replaceState(null, "", "/projects/p?graph=main");
  const input = {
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
  const rendered = await renderHook(useSharedViewLink, input);
  await rendered.rerender({ ...input, openGraphId: "clean" });
  expect(input.openGraph).not.toHaveBeenCalled();
  expect(window.location.search).toBe("?graph=clean");
  await rendered.rerender(input);
  expect(window.location.search).toBe("?graph=main");
});
