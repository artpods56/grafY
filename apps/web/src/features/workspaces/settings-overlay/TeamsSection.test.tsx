// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = vi.hoisted(() => ({
  push: vi.fn(),
  mutate: vi.fn(async () => undefined),
  workspaces: [
    {
      id: "location-personal",
      name: "Personal workspace",
      slug: "hidden-personal-slug",
      kind: "personal" as const,
      role: "owner" as const,
      capabilities: ["view_project", "manage_members"],
    },
    {
      id: "location-team",
      name: "Atlas",
      slug: "atlas",
      kind: "shared" as const,
      role: "editor" as const,
      capabilities: ["view_project"],
    },
  ],
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: state.push }),
}));
vi.mock("@/features/auth/AuthSessionBoundary", () => ({
  useAuthSession: () => ({ session: { user_id: "private-user-id" } }),
}));
vi.mock("@/hooks/use-api", () => ({
  useWorkspaces: () => ({
    data: state.workspaces,
    error: undefined,
    mutate: state.mutate,
  }),
}));
vi.mock("@/lib/api", () => ({ createWorkspace: vi.fn() }));
vi.mock("../workspace-context", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workspace-context")>()),
  useOptionalWorkspaceContext: () => ({
    workspace: { id: "location-team" },
  }),
}));

import { createWorkspace } from "@/lib/api";
import { TeamsSection } from "./TeamsSection";

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});

function buttonByText(container: HTMLElement, text: string) {
  return [...container.querySelectorAll("button")].find((candidate) =>
    candidate.textContent?.includes(text),
  )!;
}

async function render() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<TeamsSection />));
  return { container, root };
}

it("lists every workspace without slugs, roles or ids, and opens one", async () => {
  const { container, root } = await render();
  expect(container.textContent).toContain("Personal");
  expect(container.textContent).toContain("Atlas");
  expect(container.textContent).toContain("Current");
  for (const hidden of [
    "hidden-personal-slug",
    "editor",
    "manage_members",
    "private-user-id",
  ]) {
    expect(container.textContent).not.toContain(hidden);
  }
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>("[aria-label='Open Atlas']")
      ?.click(),
  );
  expect(state.push).toHaveBeenCalledWith("/workspaces/atlas/projects");

  await act(async () => buttonByText(container, "Join a team").click());
  expect(container.textContent).toContain("Ask a team owner to invite you.");
  await act(async () => root.unmount());
});

it("announces a team that could not be created as an alert", async () => {
  vi.mocked(createWorkspace).mockRejectedValueOnce(new Error("offline"));
  const { container, root } = await render();
  await act(async () => buttonByText(container, "Create team").click());
  const input = container.querySelector<HTMLInputElement>("form input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, "Planning");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => {
    container
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  expect(container.querySelector("[role='alert']")?.textContent).toBe(
    "The team could not be created.",
  );
  await act(async () => root.unmount());
});
