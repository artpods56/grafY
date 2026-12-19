// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  pickSelectOption,
  selectTriggerByLabel,
} from "@/components/ui/select.test-helpers";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  resolveCandidate: vi.fn(),
  createInvitation: vi.fn(),
  cancelInvitation: vi.fn(),
  changeRole: vi.fn(),
  setReviewAccess: vi.fn(),
  removeMember: vi.fn(),
  mutateMembers: vi.fn(),
  mutateInvitations: vi.fn(),
  refreshWorkspaces: vi.fn(),
  members: [
    {
      user: {
        id: "user-2",
        display_name: "Second User",
        email: "second@example.com",
        active: true,
      },
      role: "viewer",
      can_submit_decisions: false,
      authorization_version: 1,
      revoked_at: null,
    },
  ],
  workspace: {
    id: "workspace-1",
    name: "Operations",
    slug: "operations",
    kind: "shared",
    role: "owner",
    capabilities: ["manage_members"],
  },
  session: { user_id: "user-1" },
}));

vi.mock("@/lib/api", () => ({
  resolveWorkspaceInvitationCandidate: mocks.resolveCandidate,
  createWorkspaceInvitation: mocks.createInvitation,
  cancelWorkspaceInvitation: mocks.cancelInvitation,
  changeWorkspaceMemberRole: mocks.changeRole,
  setViewerReviewAccess: mocks.setReviewAccess,
  removeWorkspaceMember: mocks.removeMember,
}));

vi.mock("@/hooks/use-api", () => ({
  useWorkspaceMembers: () => ({
    data: mocks.members,
    error: undefined,
    mutate: mocks.mutateMembers,
  }),
  useWorkspaceInvitations: () => ({
    data: [],
    error: undefined,
    mutate: mocks.mutateInvitations,
  }),
}));

vi.mock("@/features/auth/AuthSessionBoundary", () => ({
  useAuthSession: () => ({ session: mocks.session }),
}));

vi.mock("./workspace-context", () => ({
  useWorkspaceContext: () => ({
    workspace: mocks.workspace,
    refreshWorkspaces: mocks.refreshWorkspaces,
  }),
}));

import { WorkspaceMembersSection } from "./WorkspaceMembersDialog";

function renderDialog() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  return { container, root };
}

/** The section is always open; kept so each case reads as before. */
async function openDialog(_container: HTMLElement) {
  await act(async () => {
    await Promise.resolve();
  });
}

function fillEmail(value: string) {
  const input = document.body.querySelector(
    'input[placeholder="person@example.com"]',
  );
  expect(input).toBeInstanceOf(HTMLInputElement);
  Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )?.set?.call(input, value);
  input?.dispatchEvent(new Event("input", { bubbles: true }));
}

async function submitForm() {
  await act(async () => {
    document.body
      .querySelector("form")
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.clearAllMocks();
});

beforeEach(() => {
  mocks.members[0]!.role = "viewer";
  mocks.members[0]!.can_submit_decisions = false;
  mocks.resolveCandidate.mockResolvedValue({
    recipient: { display_name: "Invitee", email: "invitee@example.com" },
  });
  mocks.createInvitation.mockResolvedValue(undefined);
  mocks.cancelInvitation.mockResolvedValue(undefined);
  mocks.changeRole.mockResolvedValue(undefined);
  mocks.setReviewAccess.mockResolvedValue(undefined);
  mocks.removeMember.mockResolvedValue(undefined);
  mocks.mutateMembers.mockResolvedValue(mocks.members);
  mocks.mutateInvitations.mockResolvedValue([]);
  mocks.refreshWorkspaces.mockResolvedValue([mocks.workspace]);
});

describe("WorkspaceMembersSection invitation behavior", () => {
  it("announces and focuses an empty required email", async () => {
    const { container, root } = renderDialog();
    await act(async () => root.render(<WorkspaceMembersSection />));
    await openDialog(container);
    await submitForm();

    const input = document.body.querySelector('input[type="email"]');
    expect(
      document.body.querySelector('[role="alert"]')?.textContent,
    ).toContain("Enter the verified email");
    const describedBy = input?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain(
      "Enter the verified email",
    );
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(mocks.resolveCandidate).not.toHaveBeenCalled();

    await act(async () => root.unmount());
  });

  it("requires candidate confirmation before sending an invitation", async () => {
    const { container, root } = renderDialog();
    await act(async () => root.render(<WorkspaceMembersSection />));
    await openDialog(container);
    fillEmail("invitee@example.com");
    await submitForm();

    expect(mocks.resolveCandidate).toHaveBeenCalledWith("workspace-1", {
      email: "invitee@example.com",
    });
    expect(mocks.createInvitation).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "grants no access until accepted",
    );

    const send = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Send invitation",
    );
    await act(async () => {
      send?.click();
      await Promise.resolve();
    });

    expect(mocks.createInvitation).toHaveBeenCalledWith("workspace-1", {
      email: "invitee@example.com",
      role: "viewer",
    });
    expect(mocks.mutateInvitations).toHaveBeenCalledOnce();
    expect(
      document.body.querySelector('[role="status"]')?.textContent,
    ).toContain("Access will begin only after it is accepted");

    await act(async () => root.unmount());
  });

  it("names the requested role select and keeps its explanation on the row", async () => {
    const { container, root } = renderDialog();
    await act(async () => root.render(<WorkspaceMembersSection />));
    await openDialog(container);

    const trigger = document.body.querySelector<HTMLButtonElement>(
      'form button[role="combobox"]',
    );
    expect(trigger).toBeInstanceOf(HTMLButtonElement);
    const label = document.body.querySelector(`label[for="${trigger?.id}"]`);
    expect(label?.textContent).toContain("Requested role");
    // The role description is now the control's own description, not a stray
    // span inside the label.
    const describedBy = trigger?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(
      [...describedBy!.split(" ")]
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" "),
    ).toContain("Can view graphs, artifacts, history, and shared activity.");

    await act(async () => root.unmount());
  });

  it.each([
    { enabled: false, action: "Grant", detail: "cannot edit or run graphs" },
    { enabled: true, action: "Revoke", detail: "Saved decisions will stay" },
  ])(
    "confirms $action review access for a viewer",
    async ({ enabled, action, detail }) => {
      mocks.members[0]!.can_submit_decisions = enabled;
      const { container, root } = renderDialog();
      await act(async () => root.render(<WorkspaceMembersSection />));
      const toggle = container.querySelector<HTMLButtonElement>(
        `button[aria-label="${action} review access for Second User"]`,
      );
      expect(toggle).toBeInstanceOf(HTMLButtonElement);
      await act(async () => toggle?.click());
      const dialog = container.querySelector('[role="alertdialog"]');
      expect(dialog?.textContent).toContain(detail);
      expect(mocks.setReviewAccess).not.toHaveBeenCalled();
      const confirm = [...container.querySelectorAll("button")].find(
        (button) => button.textContent === "Confirm change",
      );
      await act(async () => confirm?.click());
      expect(mocks.setReviewAccess).toHaveBeenCalledWith(
        "workspace-1",
        "user-2",
        !enabled,
      );
      expect(mocks.changeRole).not.toHaveBeenCalled();
      expect(mocks.mutateMembers).toHaveBeenCalledOnce();
      expect(container.querySelector('[role="alertdialog"]')).toBeNull();
      await act(async () => root.unmount());
    },
  );

  it("only offers explicit review grants to viewers", async () => {
    mocks.members[0]!.role = "editor";
    const { container, root } = renderDialog();
    await act(async () => root.render(<WorkspaceMembersSection />));
    expect(
      container.querySelector('button[aria-label*="review access"]'),
    ).toBeNull();
    await act(async () => root.unmount());
  });

  it("confirms a named role change before mutating membership", async () => {
    const { container, root } = renderDialog();
    await act(async () => root.render(<WorkspaceMembersSection />));
    await openDialog(container);

    const trigger = selectTriggerByLabel(document.body, "Role for Second User");
    await pickSelectOption(trigger, "editor");

    expect(mocks.changeRole).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "Confirm change for Second User",
    );
    const confirm = [...document.body.querySelectorAll("button")].find(
      (button) => button.textContent === "Confirm change",
    );
    await act(async () => {
      confirm?.click();
      await Promise.resolve();
    });

    expect(mocks.changeRole).toHaveBeenCalledWith("workspace-1", "user-2", {
      role: "editor",
    });
    expect(mocks.mutateMembers).toHaveBeenCalledOnce();
    expect(mocks.refreshWorkspaces).not.toHaveBeenCalled();

    await act(async () => root.unmount());
  });
});
