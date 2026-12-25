// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as stylex from "@stylexjs/stylex";
import { SWRConfig, unstable_serialize, type Cache } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import {
  pickSelectOption,
  selectTriggerByLabel,
} from "@/components/ui/select.test-helpers";
import { ApiError } from "@/lib/api/client";
import type { WorkspaceMember } from "@/lib/api/contract";
import { WorkspaceMembersSection } from "./WorkspaceMembersDialog";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  resolveCandidate: vi.fn(),
  createInvitation: vi.fn(),
  cancelInvitation: vi.fn(),
  changeRole: vi.fn(),
  setReviewAccess: vi.fn(),
  removeMember: vi.fn(),
  listMembers: vi.fn(),
  listInvitations: vi.fn(),
  refreshWorkspaces: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  resolveWorkspaceInvitationCandidate: mocks.resolveCandidate,
  createWorkspaceInvitation: mocks.createInvitation,
  cancelWorkspaceInvitation: mocks.cancelInvitation,
  changeWorkspaceMemberRole: mocks.changeRole,
  setViewerReviewAccess: mocks.setReviewAccess,
  removeWorkspaceMember: mocks.removeMember,
  listWorkspaceMembers: mocks.listMembers,
  listWorkspaceInvitations: mocks.listInvitations,
}));

vi.mock("@/features/auth/AuthSessionBoundary", () => ({
  useAuthSession: () => ({ session: { user_id: "user-1" } }),
}));

vi.mock("./workspace-context", () => ({
  useWorkspaceContext: () => ({
    workspace: { id: "workspace-1" },
    refreshWorkspaces: mocks.refreshWorkspaces,
  }),
}));

const viewer: WorkspaceMember = {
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
};
const owner: WorkspaceMember = {
  ...viewer,
  user: {
    id: "user-1",
    display_name: "Owner",
    email: "owner@example.com",
    active: true,
  },
  role: "owner",
  can_submit_decisions: true,
};
const revoked = { ...viewer, revoked_at: "2026-11-10T12:00:00Z" };
const candidate = {
  recipient: {
    user_id: "user-invitee",
    display_name: "Invitee",
    email: "invitee@example.com",
  },
};
const removeLabel = "Remove Second User (second@example.com)";

let root: Root;

async function renderMembers() {
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const cache: Cache = new Map();
  await act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => cache, shouldRetryOnError: false }}>
        <Dialog defaultOpen>
          <DialogContent size="wideSheet">
            <DialogTitle>Settings</DialogTitle>
            <WorkspaceMembersSection />
          </DialogContent>
        </Dialog>
      </SWRConfig>,
    );
  });
  return cache;
}

function button(name: string) {
  const match = [...document.querySelectorAll("button")].find(
    (element) =>
      (element.getAttribute("aria-label") ?? element.textContent) === name,
  );
  if (!match) throw new Error(`No button named ${name}`);
  return match;
}

async function fillEmail(value: string) {
  const input = document.querySelector<HTMLInputElement>(
    'input[type="email"]',
  )!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submitForm() {
  await act(async () => {
    document
      .querySelector("form")!
      .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
}

async function escape() {
  await act(async () => {
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

afterEach(async () => {
  await act(async () => root?.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.resetAllMocks();
});

beforeEach(() => {
  mocks.resolveCandidate.mockResolvedValue(candidate);
  mocks.createInvitation.mockResolvedValue(undefined);
  mocks.cancelInvitation.mockResolvedValue(undefined);
  mocks.changeRole.mockImplementation(
    async (
      _workspaceId: string,
      userId: string,
      body: { role: WorkspaceMember["role"] },
    ) => {
      const base = userId === owner.user.id ? owner : viewer;
      return {
        ...base,
        role: body.role,
        can_submit_decisions: body.role !== "viewer",
        authorization_version: base.authorization_version + 1,
      };
    },
  );
  mocks.setReviewAccess.mockImplementation(
    async (_workspaceId: string, userId: string, enabled: boolean) => {
      const base = userId === owner.user.id ? owner : viewer;
      return {
        ...base,
        role: "viewer",
        can_submit_decisions: enabled,
        authorization_version: base.authorization_version + 1,
      };
    },
  );
  mocks.removeMember.mockResolvedValue(undefined);
  mocks.listMembers.mockResolvedValue([viewer]);
  mocks.listInvitations.mockResolvedValue([]);
  mocks.refreshWorkspaces.mockResolvedValue([]);
});

describe("Workspace invitations", () => {
  it("announces and focuses an empty required email", async () => {
    await renderMembers();

    await submitForm();

    const input = document.querySelector('input[type="email"]');
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Enter the verified email",
    );
    const describedBy = input?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(document.getElementById(describedBy!)?.textContent).toContain(
      "Enter the verified email",
    );
    expect(input?.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(input);
    expect(mocks.resolveCandidate).not.toHaveBeenCalled();
  });

  it("requires candidate confirmation before sending an invitation", async () => {
    await renderMembers();
    await fillEmail("invitee@example.com");

    await submitForm();

    expect(mocks.resolveCandidate).toHaveBeenCalledWith("workspace-1", {
      email: "invitee@example.com",
    });
    expect(mocks.createInvitation).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain(
      "grants no access until accepted",
    );

    await act(async () => button("Send invitation").click());

    expect(mocks.createInvitation).toHaveBeenCalledWith("workspace-1", {
      email: "invitee@example.com",
      role: "viewer",
      expected_user_id: "user-invitee",
    });
    expect(mocks.listInvitations).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[role="status"]')?.textContent).toContain(
      "Access will begin only after it is accepted",
    );
  });

  it("drops a confirmation whose email moved and sends the newly confirmed account", async () => {
    mocks.resolveCandidate
      .mockResolvedValueOnce(candidate)
      .mockResolvedValueOnce({
        recipient: {
          ...candidate.recipient,
          user_id: "user-blair",
          display_name: "Blair",
        },
      });
    mocks.createInvitation.mockRejectedValueOnce(
      new ApiError(
        409,
        "recipient changed",
        "identity.invitation_recipient_changed",
      ),
    );
    await renderMembers();
    await fillEmail("invitee@example.com");
    await submitForm();

    await act(async () => button("Send invitation").click());

    const input = document.querySelector<HTMLInputElement>(
      'input[type="email"]',
    )!;
    expect(document.body.textContent).not.toContain("Send invitation");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "this email now belongs to a different account",
    );
    expect(input.value).toBe("invitee@example.com");
    expect(document.activeElement).toBe(input);

    await submitForm();
    await act(async () => button("Send invitation").click());

    expect(mocks.createInvitation).toHaveBeenLastCalledWith("workspace-1", {
      email: "invitee@example.com",
      role: "viewer",
      expected_user_id: "user-blair",
    });
    expect(document.querySelector('[role="alert"]')).toBeNull();
  });

  it("drops the stale confirmation when the recipient no longer exists on send", async () => {
    mocks.createInvitation.mockRejectedValueOnce(
      new ApiError(404, "recipient not found"),
    );
    await renderMembers();
    await fillEmail("invitee@example.com");
    await submitForm();

    await act(async () => button("Send invitation").click());

    const input = document.querySelector<HTMLInputElement>(
      'input[type="email"]',
    )!;
    expect(document.body.textContent).not.toContain("Send invitation");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "No eligible GrafY user was found for that verified email",
    );
    expect(input.value).toBe("invitee@example.com");
    expect(document.activeElement).toBe(input);
  });

  it("discards a late match after the address changes and sends only the new confirmed invitation", async () => {
    const first = Promise.withResolvers<typeof candidate>();
    mocks.resolveCandidate
      .mockReturnValueOnce(first.promise)
      .mockResolvedValueOnce({
        recipient: {
          user_id: "user-jamie",
          display_name: "Jamie",
          email: "jamie@example.com",
        },
      });
    await renderMembers();
    await fillEmail("invitee@example.com");
    await submitForm();

    await fillEmail("jamie@example.com");
    await act(async () => first.resolve(candidate));

    expect(document.body.textContent).not.toContain("Invitee");
    expect(document.body.textContent).not.toContain("Send invitation");
    expect(mocks.createInvitation).not.toHaveBeenCalled();

    await pickSelectOption(
      document.querySelector('form [role="combobox"]')!,
      "owner",
    );
    await submitForm();

    expect(document.body.textContent).toContain("Jamie");
    expect(document.body.textContent).toContain("Invite as owner");

    await act(async () => button("Send invitation").click());

    expect(mocks.createInvitation).toHaveBeenCalledExactlyOnceWith(
      "workspace-1",
      {
        email: "jamie@example.com",
        role: "owner",
        expected_user_id: "user-jamie",
      },
    );
  });

  it("does not show a stale lookup error or steal focus after the role changes", async () => {
    const first = Promise.withResolvers<typeof candidate>();
    mocks.resolveCandidate.mockReturnValueOnce(first.promise);
    await renderMembers();
    await fillEmail("invitee@example.com");
    await submitForm();
    const trigger = document.querySelector<HTMLButtonElement>(
      'form [role="combobox"]',
    )!;

    await pickSelectOption(trigger, "owner");
    await act(async () => first.reject(new ApiError(404, "missing")));

    expect(trigger.textContent).toBe("owner");
    expect(document.querySelector('[role="alert"]')).toBeNull();
    expect(document.activeElement).not.toBe(
      document.querySelector('input[type="email"]'),
    );
    expect(button("Find person").disabled).toBe(false);
  });

  it("names the requested role select and keeps its explanation on the row", async () => {
    await renderMembers();

    const trigger = document.querySelector<HTMLButtonElement>(
      'form button[role="combobox"]',
    );

    expect(trigger).toBeInstanceOf(HTMLButtonElement);
    const label = document.querySelector(`label[for="${trigger?.id}"]`);
    expect(label?.textContent).toContain("Requested role");
    const describedBy = trigger?.getAttribute("aria-describedby");
    expect(describedBy).toBeTruthy();
    expect(
      describedBy!
        .split(" ")
        .map((id) => document.getElementById(id)?.textContent ?? "")
        .join(" "),
    ).toContain("Can view graphs, artifacts, history, and shared activity.");
  });

  it("names each destructive action and gives it the phone touch target", async () => {
    // The global StyleX mock only reads individual styles. Unpack composed xstyle arrays too.
    const props = stylex.props;
    vi.spyOn(stylex, "props").mockImplementation((...styles: unknown[]) =>
      Reflect.apply(props, undefined, styles.flat()),
    );
    mocks.listInvitations.mockResolvedValue([
      {
        ...candidate,
        id: "invite-1",
        role: "editor",
        expires_at: "2026-12-01T10:00:00Z",
      },
    ]);

    await renderMembers();

    const cancel = button(
      "Cancel invitation for Invitee (invitee@example.com)",
    );
    expect(cancel.classList.contains("on")).toBe(true);
    expect(button(removeLabel).classList.contains("on")).toBe(true);
  });
});

describe("Workspace member changes", () => {
  it.each([
    { enabled: false, action: "Grant", detail: "cannot edit or run graphs" },
    { enabled: true, action: "Revoke", detail: "Saved decisions will stay" },
  ])(
    "confirms $action review access for a viewer",
    async ({ enabled, action, detail }) => {
      mocks.listMembers.mockResolvedValue([
        { ...viewer, can_submit_decisions: enabled },
      ]);
      await renderMembers();
      const toggle = button(`${action} review access for Second User`);

      await act(async () => toggle.click());

      const dialog = document.querySelector('[role="alertdialog"]');
      expect(dialog?.textContent).toContain(`${action} review access`);
      expect(dialog?.textContent).toContain(detail);
      expect(mocks.setReviewAccess).not.toHaveBeenCalled();

      await act(async () => button("Confirm change").click());

      expect(mocks.setReviewAccess).toHaveBeenCalledWith(
        "workspace-1",
        "user-2",
        !enabled,
      );
      expect(mocks.changeRole).not.toHaveBeenCalled();
      expect(mocks.listMembers).toHaveBeenCalledTimes(2);
      expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    },
  );

  it("only offers explicit review grants to viewers", async () => {
    mocks.listMembers.mockResolvedValue([{ ...viewer, role: "editor" }]);

    await renderMembers();

    expect(
      document.querySelector('button[aria-label*="review access"]'),
    ).toBeNull();
  });

  it("confirms a named role change before mutating membership", async () => {
    await renderMembers();
    const trigger = selectTriggerByLabel(document.body, "Role for Second User");

    await pickSelectOption(trigger, "editor");

    expect(mocks.changeRole).not.toHaveBeenCalled();
    const dialog = document.querySelector('[role="alertdialog"]');
    expect(dialog?.textContent).toContain("Change the role for Second User?");
    expect(dialog?.textContent).toContain("from viewer to editor");

    await act(async () => button("Confirm change").click());

    expect(mocks.changeRole).toHaveBeenCalledWith("workspace-1", "user-2", {
      role: "editor",
    });
    expect(mocks.listMembers).toHaveBeenCalledTimes(2);
    expect(mocks.refreshWorkspaces).not.toHaveBeenCalled();
  });

  it("focuses the safe action and returns to Remove on Escape without closing Settings", async () => {
    await renderMembers();
    const remove = button(removeLabel);

    await act(async () => remove.click());
    // Base UI schedules initial focus on the next animation frame.
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });

    const dialog = document.querySelector('[role="alertdialog"]')!;
    const title = document.getElementById(
      dialog.getAttribute("aria-labelledby")!,
    );
    const description = document.getElementById(
      dialog.getAttribute("aria-describedby")!,
    );
    expect(title?.textContent).toBe("Remove Second User from this workspace?");
    expect(description?.textContent).toContain("second@example.com");
    expect(description?.textContent).toContain(
      "immediately lose workspace access",
    );
    expect(document.activeElement).toBe(button("Keep current access"));

    await escape();

    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain(
      "Settings",
    );
    expect(document.activeElement).toBe(remove);
    expect(mocks.removeMember).not.toHaveBeenCalled();
  });

  it("returns focus to the role trigger after dismissing a proposed role change", async () => {
    await renderMembers();
    const trigger = selectTriggerByLabel(document.body, "Role for Second User");
    await pickSelectOption(trigger, "owner");

    await escape();

    expect(document.activeElement).toBe(trigger);
    expect(trigger.textContent).toBe("viewer");
    expect(mocks.changeRole).not.toHaveBeenCalled();
  });

  it("treats a roster containing only former members as empty", async () => {
    mocks.listMembers.mockResolvedValue([revoked]);

    await renderMembers();

    expect(document.body.textContent).toContain("No members returned.");
    expect(document.body.textContent).not.toContain("Second User");
    expect(
      document.querySelector('[aria-label="Role for Second User"]'),
    ).toBeNull();
  });

  it("keeps a removed member hidden after refresh returns their revoked record and focuses the surviving row", async () => {
    mocks.listMembers
      .mockResolvedValueOnce([owner, viewer])
      .mockResolvedValue([owner, revoked]);
    const removal = Promise.withResolvers<void>();
    mocks.removeMember.mockReturnValueOnce(removal.promise);
    await renderMembers();
    const remove = button(removeLabel);
    await act(async () => remove.click());

    await act(async () => button("Confirm change").click());

    expect(remove.disabled).toBe(true);
    expect(button("Role for Second User").disabled).toBe(true);
    expect(button("Grant review access for Second User").disabled).toBe(true);
    expect(mocks.removeMember).toHaveBeenCalledExactlyOnceWith(
      "workspace-1",
      "user-2",
    );

    await act(async () => removal.resolve());

    expect(mocks.listMembers).toHaveBeenCalledTimes(2);
    expect(document.body.textContent).not.toContain("Second User");
    expect(document.activeElement).toBe(button("Role for Owner"));
  });

  it("patches the scoped SWR roster before refresh and keeps it patched if refresh fails", async () => {
    const refresh = Promise.withResolvers<readonly WorkspaceMember[]>();
    mocks.listMembers
      .mockResolvedValueOnce([viewer])
      .mockReturnValueOnce(refresh.promise);
    const cache = await renderMembers();
    const key = unstable_serialize([
      "workspace-members",
      "user-1",
      "workspace-1",
    ]);
    await act(async () => button(removeLabel).click());

    await act(async () => button("Confirm change").click());

    expect(cache.get(key)?.data).toEqual([]);
    expect(document.body.textContent).toContain("No members returned.");
    expect(document.activeElement).toBe(
      document.querySelector('input[type="email"]'),
    );

    await act(async () => refresh.reject(new Error("offline")));

    expect(cache.get(key)?.data).toEqual([]);
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Change saved, but member list refresh failed.",
    );
    expect(document.querySelector("form")).toBeNull();
    expect(document.activeElement).not.toBe(document.body);
  });

  it("dismisses a proposal when a concurrent refresh revokes its member", async () => {
    const refresh = Promise.withResolvers<readonly WorkspaceMember[]>();
    mocks.listMembers
      .mockResolvedValueOnce([owner, viewer])
      .mockReturnValueOnce(refresh.promise);
    await renderMembers();
    const ownerRole = selectTriggerByLabel(document.body, "Role for Owner");
    await pickSelectOption(ownerRole, "editor");
    await act(async () => button("Confirm change").click());
    await act(async () => button(removeLabel).click());
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();

    await act(async () =>
      refresh.resolve([{ ...owner, role: "editor" }, revoked]),
    );

    expect(document.querySelector('[role="alertdialog"]')).toBeNull();
    expect(document.body.textContent).not.toContain("Second User");
    expect(mocks.removeMember).not.toHaveBeenCalled();
  });

  it("keeps the row and reports a rejected removal", async () => {
    mocks.removeMember.mockRejectedValueOnce(new ApiError(409, "conflict"));
    await renderMembers();
    await act(async () => button(removeLabel).click());

    await act(async () => button("Confirm change").click());

    expect(button(removeLabel).disabled).toBe(false);
    expect(mocks.listMembers).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "state changed elsewhere",
    );
  });

  it("rechecks authority on a denied change without retrying", async () => {
    mocks.removeMember.mockRejectedValueOnce(new ApiError(403, "denied"));
    await renderMembers();
    await act(async () => button(removeLabel).click());

    await act(async () => button("Confirm change").click());

    expect(mocks.refreshWorkspaces).toHaveBeenCalledOnce();
    expect(mocks.removeMember).toHaveBeenCalledOnce();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Permission changed",
    );
    expect(document.querySelector("form")).toBeNull();
  });

  it("keeps the second row pending when the first row finishes", async () => {
    const first = Promise.withResolvers<void>();
    const second = Promise.withResolvers<void>();
    mocks.removeMember
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    mocks.listMembers
      .mockResolvedValueOnce([owner, viewer])
      .mockResolvedValueOnce([owner, revoked])
      .mockResolvedValueOnce([]);
    await renderMembers();
    await act(async () => button(removeLabel).click());
    await act(async () => button("Confirm change").click());
    await act(async () => button("Remove Owner (owner@example.com)").click());
    await act(async () => button("Confirm change").click());

    await act(async () => first.resolve());

    expect(button("Role for Owner").disabled).toBe(true);
    expect(button("Remove Owner (owner@example.com)").disabled).toBe(true);

    await act(async () => second.reject(new ApiError(409, "last owner")));

    expect(button("Role for Owner").disabled).toBe(false);
  });

  it("patches a completed promotion so an overlapping removal cannot revert it", async () => {
    const promoted: WorkspaceMember = {
      ...viewer,
      role: "editor",
      can_submit_decisions: true,
      authorization_version: 2,
    };
    const refreshA = Promise.withResolvers<readonly WorkspaceMember[]>();
    const refreshB = Promise.withResolvers<readonly WorkspaceMember[]>();
    mocks.changeRole.mockResolvedValueOnce(promoted);
    mocks.removeMember.mockResolvedValueOnce(undefined);
    mocks.listMembers
      .mockResolvedValueOnce([owner, viewer])
      .mockReturnValueOnce(refreshA.promise)
      .mockReturnValueOnce(refreshB.promise);
    await renderMembers();

    await pickSelectOption(
      selectTriggerByLabel(document.body, "Role for Second User"),
      "editor",
    );
    await act(async () => button("Confirm change").click());

    await act(async () => button("Remove Owner (owner@example.com)").click());
    await act(async () => button("Confirm change").click());

    await act(async () => refreshA.resolve([owner, viewer]));

    expect(
      selectTriggerByLabel(document.body, "Role for Second User").textContent,
    ).toBe("editor");
    expect(
      document.querySelector('button[aria-label*="review access"]'),
    ).toBeNull();

    await act(async () => refreshB.resolve([promoted]));

    expect(
      selectTriggerByLabel(document.body, "Role for Second User").textContent,
    ).toBe("editor");
    expect(
      document.querySelector('button[aria-label*="review access"]'),
    ).toBeNull();
  });

  it("hides management controls when reopening Members fails with 403 over cached rows", async () => {
    mocks.listMembers.mockRejectedValueOnce(new ApiError(403, "denied"));
    const container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    const cache: Cache = new Map([
      [
        unstable_serialize(["workspace-members", "user-1", "workspace-1"]),
        { data: [owner] },
      ],
    ]);

    await act(async () => {
      root.render(
        <SWRConfig
          value={{
            provider: () => cache,
            shouldRetryOnError: false,
            dedupingInterval: 0,
            revalidateOnMount: true,
          }}
        >
          <Dialog defaultOpen>
            <DialogContent size="wideSheet">
              <DialogTitle>Settings</DialogTitle>
              <WorkspaceMembersSection />
            </DialogContent>
          </Dialog>
        </SWRConfig>,
      );
    });

    // SWR defers the mount revalidation to the next animation frame when the
    // cache already holds data for the key (swr/dist/index/index.mjs:
    // `rAF(softRevalidate)` in the mount effect). Wait for that frame so the
    // 403 rejection and the resulting re-render land before the assertions.
    await act(async () => {
      await new Promise(requestAnimationFrame);
    });

    expect(mocks.listMembers).toHaveBeenCalledOnce();
    expect(document.querySelector("form")).toBeNull();
    expect(document.querySelector('[aria-label="Role for Owner"]')).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Permission changed",
    );
    expect(mocks.refreshWorkspaces).toHaveBeenCalledOnce();
  });

  it("hides the invite form and refreshes capabilities when sending returns 403", async () => {
    mocks.createInvitation.mockRejectedValueOnce(new ApiError(403, "denied"));
    await renderMembers();
    await fillEmail("invitee@example.com");
    await submitForm();

    await act(async () => button("Send invitation").click());

    expect(mocks.refreshWorkspaces).toHaveBeenCalledOnce();
    expect(document.querySelector("form")).toBeNull();
    expect(document.body.textContent).not.toContain("Send invitation");
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Member management is unavailable",
    );
  });

  it("refreshes capabilities when a roster refresh after self-demotion returns 403", async () => {
    mocks.listMembers
      .mockResolvedValueOnce([owner])
      .mockRejectedValueOnce(new ApiError(403, "denied"));
    await renderMembers();

    await pickSelectOption(
      selectTriggerByLabel(document.body, "Role for Owner"),
      "viewer",
    );
    await act(async () => button("Confirm change").click());

    expect(mocks.refreshWorkspaces).toHaveBeenCalledOnce();
    expect(document.querySelector("form")).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Change saved, but member list refresh failed.",
    );
  });

  it("hides controls and refreshes capabilities when a stale lookup returns 403 after editing", async () => {
    const first = Promise.withResolvers<typeof candidate>();
    mocks.resolveCandidate.mockReturnValueOnce(first.promise);
    await renderMembers();
    await fillEmail("invitee@example.com");
    await submitForm();

    await fillEmail("jamie@example.com");
    await act(async () => first.reject(new ApiError(403, "denied")));

    expect(mocks.refreshWorkspaces).toHaveBeenCalledOnce();
    expect(document.querySelector("form")).toBeNull();
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Member management is unavailable",
    );
  });
});
