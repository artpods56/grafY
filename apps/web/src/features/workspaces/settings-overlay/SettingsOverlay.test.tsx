// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = vi.hoisted(() => ({
  search: "settings=keys",
  compact: false,
  kind: "shared" as "shared" | "personal",
  invitations: [{ id: "invite-1" }] as unknown[],
}));

vi.mock("next/navigation", () => ({
  // Reads the live URL, as Next does after a History API write.
  useSearchParams: () => new URLSearchParams(window.location.search),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));

vi.mock("@/features/auth/AuthSessionBoundary", () => ({
  useAuthSession: () => ({ session: { user_id: "user-1" } }),
}));

vi.mock("@/hooks/use-api", () => ({
  useMyWorkspaceInvitations: () => ({ data: state.invitations }),
}));

vi.mock("@/hooks/use-media-query", () => ({
  useMediaQuery: () => state.compact,
}));

vi.mock("../workspace-context", () => ({
  useWorkspaceContext: () => ({
    workspace: {
      id: "workspace-1",
      name: "Operations",
      slug: "operations",
      kind: state.kind,
    },
  }),
  workspaceSelectorLabel: (workspace: { kind: string; name: string }) =>
    workspace.kind === "personal" ? "Personal" : workspace.name,
}));

vi.mock("../WorkspaceSettings", () => ({
  WorkspaceSettings: ({
    section,
    initialProvider,
  }: {
    section: string;
    initialProvider?: string | null;
  }) => (
    <div data-body={section} data-provider={initialProvider ?? ""}>
      body
    </div>
  ),
}));

vi.mock("./TeamsSection", () => ({
  TeamsSection: () => <div data-body="teams">teams</div>,
}));

vi.mock("./InvitationsSection", () => ({
  InvitationsSection: () => <div data-body="invitations">invitations</div>,
}));

import { SettingsOverlay } from "./SettingsOverlay";

const roots = new Set<Root>();

afterEach(async () => {
  for (const root of roots) await act(async () => root.unmount());
  roots.clear();
  document.body.replaceChildren();
  state.search = "settings=keys";
  state.compact = false;
  state.kind = "shared";
  state.invitations = [{ id: "invite-1" }];
});

async function render() {
  window.history.replaceState(
    null,
    "",
    `/workspaces/operations/projects?${state.search}`,
  );
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.add(root);
  await act(async () => root.render(<SettingsOverlay />));
  await act(async () => vi.dynamicImportSettled());
  return root;
}

function dialog(): HTMLElement {
  const element = document.querySelector<HTMLElement>("[role='dialog']");
  if (!element) throw new Error("Settings is not open");
  return element;
}

describe("SettingsOverlay", () => {
  it("stays closed without ?settings=", async () => {
    state.search = "graph=g";
    await render();
    expect(document.querySelector("[role='dialog']")).toBeNull();
  });

  it("opens over the page at the section the URL names", async () => {
    await render();
    expect(dialog().textContent).toContain("Settings · Operations");
    const nav = dialog().querySelector("nav[aria-label='Settings sections']");
    const labels = [...(nav?.querySelectorAll("button") ?? [])].map(
      (button) => button.textContent,
    );
    expect(labels).toEqual([
      "General",
      "Members",
      "Teams",
      "Invitations(1)",
      "API keys",
      "Tool packs",
      "Access tokens",
      "MCP",
    ]);
    expect(nav?.querySelector("[aria-current='page']")?.textContent).toBe(
      "API keys",
    );
    expect(dialog().querySelector("[data-body='keys']")).not.toBeNull();
    expect(
      dialog().querySelector("button[aria-label='Close settings']"),
    ).not.toBeNull();
  });

  it("switches section by replace and closes by removing the param", async () => {
    await render();
    const before = window.history.length;
    const packs = dialog().querySelector<HTMLButtonElement>(
      "button[data-settings-section='packs']",
    );
    await act(async () => packs?.click());
    expect(window.location.search).toBe("?settings=packs");
    expect(window.history.length).toBe(before);

    const close = dialog().querySelector<HTMLButtonElement>(
      "button[aria-label='Close settings']",
    );
    await act(async () => close?.click());
    expect(window.location.search).toBe("");
  });

  it("reads Members as General in a personal workspace and hides it", async () => {
    state.kind = "personal";
    state.search = "settings=members";
    await render();
    expect(dialog().textContent).toContain("Settings · Personal");
    expect(
      dialog().querySelector("[data-settings-section='members']"),
    ).toBeNull();
    expect(dialog().querySelector("[data-body='general']")).not.toBeNull();
  });

  it("hands the one-shot provider to API keys and removes it from the URL", async () => {
    state.search = "settings=keys&provider=mistral";
    await render();
    expect(
      dialog()
        .querySelector("[data-body='keys']")
        ?.getAttribute("data-provider"),
    ).toBe("mistral");
    expect(window.location.search).toBe("?settings=keys");
  });

  it("on a phone, opens General as the section list and goes back to it", async () => {
    state.compact = true;
    state.search = "settings=general";
    await render();
    const list = dialog().querySelector("nav[aria-label='Settings sections']");
    expect(list).not.toBeNull();
    expect(dialog().querySelector("[data-body]")).toBeNull();

    await act(async () =>
      dialog()
        .querySelector<HTMLButtonElement>(
          "button[data-settings-section='keys']",
        )
        ?.click(),
    );
    expect(window.location.search).toBe("?settings=keys");
    expect(document.activeElement?.getAttribute("aria-label")).toBe(
      "Back to Settings",
    );
    expect(dialog().textContent).toContain("Settings · API keys");

    await act(async () =>
      dialog()
        .querySelector<HTMLButtonElement>(
          "button[aria-label='Back to Settings']",
        )
        ?.click(),
    );
    expect(document.activeElement?.getAttribute("data-settings-section")).toBe(
      "keys",
    );
    expect(
      dialog().querySelector("nav[aria-label='Settings sections']"),
    ).not.toBeNull();
  });

  it("on a phone, opens a page loaded with a deep link at that section", async () => {
    state.compact = true;
    state.search = "settings=keys";
    await render();
    expect(dialog().textContent).toContain("Settings · API keys");
    expect(dialog().querySelector("[data-body='keys']")).not.toBeNull();
  });
});

it("reports an offline change in the Settings header without replacing the section", async () => {
  await render();
  const section = dialog().querySelector('[data-body="keys"]');
  const online = vi
    .spyOn(window.navigator, "onLine", "get")
    .mockReturnValue(false);
  try {
    act(() => {
      window.dispatchEvent(new Event("offline"));
    });

    const status = dialog().querySelector('[role="status"]');
    expect(status?.textContent).toBe("No connection");
    expect(status?.parentElement?.contains(dialog().querySelector("h2"))).toBe(
      true,
    );
    expect(dialog().querySelector('[data-body="keys"]')).toBe(section);
  } finally {
    online.mockRestore();
  }
});

it("keeps the current section mounted while Settings exits", async () => {
  const root = await render();
  const popup = dialog();
  const keys = popup.querySelector('[data-body="keys"]')!;
  const exit = Promise.withResolvers<void>();
  Object.assign(popup, { getAnimations: () => [{ finished: exit.promise }] });

  window.history.replaceState(null, "", "/workspaces/operations/projects");
  await act(async () => root.render(<SettingsOverlay />));

  expect(keys.isConnected).toBe(true);
  expect(popup.querySelector('[data-body="general"]')).toBeNull();
  exit.resolve();
});
