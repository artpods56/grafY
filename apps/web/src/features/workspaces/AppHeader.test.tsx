// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

import type { Session, Workspace } from "@/lib/api";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/workspaces/me/projects",
}));
vi.mock("next/link", () => ({
  default: ({ children, ...props }: React.ComponentProps<"a">) => (
    <a {...props}>{children}</a>
  ),
}));
vi.mock("@/components/brand", () => ({ BrandIcon: () => <span /> }));
vi.mock("@/components/theme", () => ({
  useTheme: () => ({ setPreference: vi.fn(), preference: "system" }),
}));
vi.mock("@/hooks/use-api", () => ({
  useMyWorkspaceInvitations: () => ({ data: [{ id: "a" }, { id: "b" }] }),
  useOperatorStatus: () => ({ data: undefined }),
}));

import { AppHeader } from "./AppHeader";

const workspace: Workspace = {
  id: "me",
  name: "Personal workspace",
  slug: "me",
  kind: "personal",
  role: "owner",
  capabilities: [],
};
const session = {
  user_id: "user-1",
  display_name: "Ada Lovelace",
  email: "ada@example.test",
} as Session;

afterEach(() => {
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

async function render(onOpenSettings = vi.fn(), pageLabel?: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(
      <AppHeader
        workspaces={[workspace]}
        activeSlug="me"
        session={session}
        onLogout={vi.fn(async () => undefined)}
        onOpenSettings={onOpenSettings}
        pageLabel={pageLabel}
      />,
    ),
  );
  return { container, root, onOpenSettings };
}

it("draws the grafy Y, the switcher, ⚙ with the invitation count and the avatar", async () => {
  const { container, root, onOpenSettings } = await render();
  expect(
    container.querySelector("a[href='/workspaces/me/projects']"),
  ).not.toBeNull();
  expect(
    container.querySelector("[aria-label='Switch workspace']"),
  ).not.toBeNull();
  const settings = container.querySelector<HTMLButtonElement>(
    "[aria-label='Settings, 2 invitations']",
  );
  await act(async () => settings?.click());
  expect(onOpenSettings).toHaveBeenCalledWith("general");
  expect(
    container.querySelector("[aria-label='Account menu']")?.textContent,
  ).toBe("AL");
  expect(container.textContent).not.toContain("No connection");
  await act(async () => root.unmount());
});

it("shows the No connection pill while offline", async () => {
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
  const { container, root } = await render();
  expect(container.querySelector("[role='status']")?.textContent).toBe(
    "No connection",
  );
  await act(async () => root.unmount());
  vi.restoreAllMocks();
});

it("draws the page crumb after the workspace crumb when there is one", async () => {
  const { container, root } = await render(vi.fn(), "Projects");
  const workspaceCrumb = container.querySelector<HTMLButtonElement>(
    "[aria-label='Workspace: Personal']",
  );
  expect(workspaceCrumb?.textContent).toBe("Personal");
  expect(container.textContent).toContain("Projects");
  await act(async () => root.unmount());
});

it("draws no page crumb without a page", async () => {
  const { container, root } = await render();
  expect(container.textContent).not.toContain("Projects");
  await act(async () => root.unmount());
});
