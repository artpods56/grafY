// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = vi.hoisted(() => ({
  capabilities: ["view_project", "edit_project"] as string[],
  panelProps: null as Record<string, unknown> | null,
}));

vi.mock("@/features/workspaces/WorkspaceLayout", () => ({
  useWorkspaceContext: () => ({
    workspace: {
      id: "ws-1",
      name: "Atlas",
      slug: "atlas",
      kind: "shared",
      capabilities: state.capabilities,
    },
  }),
  workspaceSelectorLabel: (workspace: { name: string }) => workspace.name,
}));

vi.mock("../../artifacts/side-panel/LibraryPanel", () => ({
  LibraryPanel: (props: Record<string, unknown>) => {
    state.panelProps = props;
    return <div data-library-panel="" />;
  },
}));

import { WorkspaceLibraryPage } from "./WorkspaceLibraryPage";

afterEach(() => {
  document.body.replaceChildren();
});

async function renderPage() {
  const container = document.createElement("div");
  document.body.append(container);
  await act(async () => createRoot(container).render(<WorkspaceLibraryPage />));
  return container;
}

it("shows the Workspace Library in page mode with its title", async () => {
  const container = await renderPage();
  expect(container.querySelector("h1")?.textContent).toBe("Library");
  expect(state.panelProps).toMatchObject({
    workspaceId: "ws-1",
    canEdit: true,
    layout: "page",
  });
  expect(document.title).toBe("Library · Atlas — Grafy");
});

it("lets a viewer browse without folder or upload actions", async () => {
  state.capabilities = ["view_project"];
  await renderPage();
  expect(state.panelProps).toMatchObject({ canEdit: false });
});
