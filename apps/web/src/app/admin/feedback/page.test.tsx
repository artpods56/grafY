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

vi.mock("@/hooks/use-api", () => ({
  useWorkspaces: () => ({ data: state.workspaces, error: state.error }),
}));

import AdminFeedbackRedirectPage from "./page";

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
  await act(async () => root.render(<AdminFeedbackRedirectPage />));
  await act(async () => root.unmount());
  return container;
}

it("lands an old bookmark on the usual workspace's feedback reports page", async () => {
  state.workspaces = [
    { id: "team", slug: "atlas", name: "Atlas", kind: "shared" },
    { id: "me", slug: "my space", name: "Me", kind: "personal" },
  ];
  await render();
  expect(state.replace).toHaveBeenCalledWith(
    "/workspaces/my%20space/admin/feedback",
  );
});

it("sends an account with no workspace to the create-or-join page", async () => {
  state.workspaces = [];
  await render();
  expect(state.replace).toHaveBeenCalledWith("/workspaces");
});

it("waits for the workspaces before redirecting", async () => {
  await render();
  expect(state.replace).not.toHaveBeenCalled();
});
