import type { KeyedMutator } from "swr";

import {
  changeWorkspaceMemberRole,
  listWorkspaceMembers,
  removeWorkspaceMember,
  setViewerReviewAccess,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import type { WorkspaceMember, WorkspaceRole } from "@/lib/api/contract";

export type MemberAction =
  | { kind: "role"; member: WorkspaceMember; role: WorkspaceRole }
  | { kind: "review"; member: WorkspaceMember }
  | { kind: "remove"; member: WorkspaceMember };

export class MemberListRefreshError extends Error {
  override readonly cause: unknown;

  constructor(cause: unknown) {
    super(
      "Member change was saved, but the member list could not be refreshed.",
    );
    this.name = "MemberListRefreshError";
    this.cause = cause;
  }
}

function applyChange(workspaceId: string, action: MemberAction) {
  const { member } = action;
  switch (action.kind) {
    case "remove":
      return removeWorkspaceMember(workspaceId, member.user.id);
    case "review":
      return setViewerReviewAccess(
        workspaceId,
        member.user.id,
        !member.can_submit_decisions,
      );
    case "role":
      return changeWorkspaceMemberRole(workspaceId, member.user.id, {
        role: action.role,
      });
  }
}

export async function executeMemberMutation(
  workspaceId: string,
  action: MemberAction,
  mutateMembers: KeyedMutator<readonly WorkspaceMember[]>,
  refreshWorkspaceCapabilities: () => Promise<unknown>,
): Promise<void> {
  const updated = await (async () => {
    try {
      return await applyChange(workspaceId, action);
    } catch (error) {
      if (error instanceof ApiError && error.status === 403) {
        try {
          await refreshWorkspaceCapabilities();
        } catch {
          // Preserve the denied mutation as the primary outcome while authority is uncertain.
        }
      }
      throw error;
    }
  })();

  try {
    // Commit the server-confirmed row before refreshing so an overlapping SWR
    // mutation or a failed read cannot revert a completed change.
    if (action.kind === "remove") {
      await mutateMembers(
        (current) =>
          current?.filter((row) => row.user.id !== action.member.user.id),
        { revalidate: false },
      );
    } else if (updated) {
      await mutateMembers(
        (current) =>
          current?.map((row) =>
            row.user.id === updated.user.id &&
            row.authorization_version <= updated.authorization_version
              ? updated
              : row,
          ),
        { revalidate: false },
      );
    }
    // A bare SWR revalidation reports errors through the hook, not this promise.
    await mutateMembers(listWorkspaceMembers(workspaceId), {
      revalidate: false,
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      try {
        await refreshWorkspaceCapabilities();
      } catch {
        // Keep the refresh warning as the primary outcome while authority is uncertain.
      }
    }
    throw new MemberListRefreshError(error);
  }
}
