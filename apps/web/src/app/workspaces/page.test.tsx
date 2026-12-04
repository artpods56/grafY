// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = vi.hoisted(() => ({
  replace: vi.fn(),
  workspaces: undefined as unknown[] | undefined,
  error: undefined as unknown,
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: state.replace, push: vi.fn() }),
}));

vi.mock("@/features/auth/AuthSessionBoundary", () => ({
  useAuthSession: () => ({
    session: { user_id: "private-user-id" },
    logout: vi.fn(),
  }),
}));

vi.mock("@/features/workspaces/WorkspaceRail", () => ({
  WorkspaceRail: () => <aside data-workspace-rail />,
}));

vi.mock("@/features/workspaces/settings-overlay/TeamsSection", () => ({
  TeamsSection: () => <section data-teams-section />,
}));

vi.mock("@/hooks/use-api", () => ({
  useWorkspaces: () => ({ data: state.workspaces, error: state.error }),
}));

import WorkspacesPage from "./page";

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
  state.workspaces = undefined;
  state.error = undefined;
});

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<WorkspacesPage />));
  return { container, root };
}

it("opens Settings › Teams over the personal workspace's Projects", async () => {
  state.workspaces = [
    { id: "team", slug: "atlas", name: "Atlas", kind: "shared" },
    { id: "me", slug: "my space", name: "Me", kind: "personal" },
  ];
  const { container, root } = await render();
  expect(state.replace).toHaveBeenCalledWith(
    "/workspaces/my%20space/projects?settings=teams",
  );
  expect(container.querySelector("[data-teams-section]")).toBeNull();
  await act(async () => root.unmount());
});

it("shows the create-or-join page when no workspace resolves", async () => {
  state.workspaces = [];
  const { container, root } = await render();
  expect(state.replace).not.toHaveBeenCalled();
  expect(container.querySelector("[data-teams-section]")).not.toBeNull();
  expect(container.querySelector("h1")?.textContent).toBe("Teams");
  expect(container.textContent).not.toContain("private-user-id");
  await act(async () => root.unmount());
});
