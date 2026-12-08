// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const state = vi.hoisted(() => ({
  push: vi.fn(),
  accept: vi.fn(),
  decline: vi.fn(),
  mutate: vi.fn(async () => undefined),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: state.push }),
}));
vi.mock("swr", () => ({ useSWRConfig: () => ({ mutate: vi.fn() }) }));
vi.mock("@/features/auth/AuthSessionBoundary", () => ({
  useAuthSession: () => ({ session: { user_id: "user-1" } }),
}));
vi.mock("@/hooks/use-api", () => ({
  useMyWorkspaceInvitations: () => ({
    data: [
      {
        id: "invite-1",
        role: "editor",
        expires_at: "2026-12-20T00:00:00Z",
        workspace: { id: "w2", name: "Atlas", slug: "atlas" },
        invited_by: { display_name: "Grace", email: "grace@example.test" },
      },
    ],
    error: undefined,
    mutate: state.mutate,
  }),
}));
vi.mock("@/lib/api", () => ({
  acceptWorkspaceInvitation: state.accept,
  declineWorkspaceInvitation: state.decline,
}));

import { InvitationsSection } from "./InvitationsSection";

afterEach(() => {
  document.body.replaceChildren();
  vi.clearAllMocks();
});

it("says the role as a sentence and lands on the Workspace's Projects on Accept", async () => {
  state.accept.mockResolvedValue({ slug: "atlas" });
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => root.render(<InvitationsSection />));
  expect(container.textContent).toContain(
    "Grace invited you to Atlas. You'll be able to see, create, edit and run its projects.",
  );
  expect(container.textContent).not.toContain("editor");
  const accept = [...container.querySelectorAll("button")].find(
    (button) => button.textContent === "Accept",
  );
  await act(async () => accept?.click());
  expect(state.accept).toHaveBeenCalledWith("invite-1");
  expect(state.push).toHaveBeenCalledWith("/workspaces/atlas/projects");
  await act(async () => root.unmount());
});
