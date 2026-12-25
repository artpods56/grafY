"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { phoneTouch } from "@/components/ui/touch-target";
import { Notice, type NoticeTone } from "@/components/ui/notice";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useWorkspaceInvitations, useWorkspaceMembers } from "@/hooks/use-api";
import {
  cancelWorkspaceInvitation,
  createWorkspaceInvitation,
  resolveWorkspaceInvitationCandidate,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import type {
  WorkspaceInvitation,
  WorkspaceMember,
  WorkspaceRole,
} from "@/lib/api/contract";
import { t } from "@/lib/i18n";
import { useEffectReducer } from "@/lib/state";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  executeMemberMutation,
  MemberListRefreshError,
  type MemberAction,
} from "./workspace-member-mutation";
import {
  initialInvitation,
  invitationReducer,
} from "./workspace-invitation-reducer";
import { useWorkspaceContext } from "./workspace-context";

const MONO =
  "var(--font-geist-mono), ui-monospace, SFMono-Regular, Menlo, monospace";

const roles: readonly WorkspaceRole[] = ["viewer", "editor", "owner"];
const RECIPIENT_CHANGED = "identity.invitation_recipient_changed";
const fieldErrorMessages = {
  empty: "settings.members.emailRequired",
  notFound: "settings.members.notFound",
  recipientChanged: "settings.members.recipientChanged",
} as const;
const roleDescriptions: Record<WorkspaceRole, string> = {
  viewer: "Can view graphs, artifacts, history, and shared activity.",
  editor: "Can also submit review decisions and create, edit, and run graphs.",
  owner: "Has full access, including member and workspace administration.",
};

function personLabel(person: WorkspaceInvitation["recipient"]) {
  const { display_name: name, email } = person;
  if (name && email && name !== email) return `${name} (${email})`;
  return name ?? email ?? "Workspace member";
}

function memberActionTitle(action: MemberAction) {
  const person = memberName(action.member);
  switch (action.kind) {
    case "remove":
      return t("settings.members.removeTitle", { person });
    case "role":
      return t("settings.members.roleTitle", { person });
    case "review":
      return action.member.can_submit_decisions
        ? t("settings.members.revokeTitle", { person })
        : t("settings.members.grantTitle", { person });
  }
}

function describeMemberAction(action: MemberAction) {
  switch (action.kind) {
    case "remove":
      return "They will immediately lose workspace access and active collaboration sessions will close.";
    case "review":
      return action.member.can_submit_decisions
        ? "They will keep view access and lose the ability to submit decisions in this workspace. Saved decisions will stay in place."
        : "They will be able to submit decisions in all projects in this workspace. They will remain a viewer and cannot edit or run graphs.";
    case "role":
      return `Change their role from ${action.member.role} to ${action.role}. ${roleDescriptions[action.role]}${action.role === "viewer" ? " Review access will be off." : ""}`;
  }
}

const s = stylex.create({
  /**
   * `.grafy-member-form` is a flex row and gave its `flex: 1` to the `label` it
   * held. A `Field` root is a div, so the share of the row has to come from here.
   */
  formField: {
    flex: "1 1 0%",
  },
  form: {
    display: "flex",
    alignItems: {
      default: "end",
      "@media (max-width: 860px)": "stretch",
    },
    flexDirection: {
      default: "row",
      "@media (max-width: 860px)": "column",
    },
    gap: "8px",
  },
  formLabel: {
    display: "grid",
    flex: "1",
    gap: "5px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
  },
  formInput: {
    minHeight: {
      default: "36px",
      "@media (max-width: 620px)": "44px",
    },
    padding: "0 10px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorBorder,
      ":focus": tokens.colorAccentBorder,
    },
    borderRadius: tokens.radiusSm,
    outline: "0",
    backgroundColor: tokens.colorSurface,
    color: tokens.colorText,
    fontSize: tokens.fontSizeMd,
  },
  memberEmpty: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
  },
  memberList: {
    display: "grid",
    gap: "1px",
  },
  memberRow: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) 100px auto",
      "@media (max-width: 860px)": "minmax(0, 1fr) auto",
    },
    alignItems: "center",
    gap: {
      default: "9px",
      "@media (max-width: 620px)": "12px",
    },
    padding: "11px 0",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  memberRowMain: {
    display: "grid",
    gap: "2px",
    minWidth: 0,
  },
  memberRowName: {
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 500,
    textOverflow: "ellipsis",
  },
  memberRowDetail: {
    overflow: "hidden",
    color: tokens.colorMuted,
    fontFamily: MONO,
    fontSize: tokens.fontSizeXs,
    textOverflow: "ellipsis",
  },
  reviewAction: {
    justifySelf: "start",
    marginTop: "3px",
  },
  /** The role select's grid placement from the 860px breakpoint down. */
  memberRowSelect: {
    gridColumn: {
      default: "auto",
      "@media (max-width: 860px)": "2",
    },
    gridRow: {
      default: "auto",
      "@media (max-width: 860px)": "1",
    },
  },
  /** The remove button's grid placement from the 860px breakpoint down. */
  memberRowRemove: {
    gridColumn: {
      default: "auto",
      "@media (max-width: 860px)": "1 / -1",
    },
    justifySelf: {
      default: "unset",
      "@media (max-width: 860px)": "start",
    },
  },
  invitationConfirm: {
    display: "grid",
    gap: "8px",
    overflowWrap: "anywhere",
    margin: "12px 0 18px",
    padding: "14px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorBg,
    fontSize: tokens.fontSizeMd,
  },
  invitationConfirmEmail: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  // Base UI omits the backdrop when a dialog is nested in Settings.
  confirmation: {
    boxShadow: `${tokens.shadowNodeRaised}, 0 0 0 100vmax light-dark(rgba(17, 17, 17, 0.25), rgba(0, 0, 0, 0.5))`,
  },
  confirmTitle: { overflowWrap: "anywhere", paddingInlineEnd: tokens.space6 },
  confirmEmail: {
    display: "block",
    overflowWrap: "anywhere",
    marginBottom: tokens.space2,
  },
  confirmActions: { marginTop: tokens.space4 },
  invitationActions: {
    flexWrap: "wrap",
    display: "flex",
    justifyContent: "flex-end",
    gap: "8px",
  },
});

function memberName(member: WorkspaceMember): string {
  return member.user.display_name ?? member.user.email ?? "Workspace member";
}

function focusWarning(warning: HTMLDivElement | null) {
  if (document.activeElement === document.body) warning?.focus();
}

/** A message in the members panel. Its tone is what the text actually says. */
type MemberMessage = { text: string; tone: NoticeTone };

function operationError(error: unknown): MemberMessage {
  if (error instanceof MemberListRefreshError)
    return {
      text: "Change saved, but member list refresh failed.",
      tone: "warning",
    };
  if (!(error instanceof ApiError))
    return {
      text: "The member change could not be completed.",
      tone: "danger",
    };
  if (error.status === 403)
    return {
      text: "Permission changed. Member management is unavailable until your access is updated; the denied change was not retried.",
      tone: "danger",
    };
  if (error.status === 404)
    return {
      text: "The requested person or workspace is no longer available.",
      tone: "danger",
    };
  if (error.status === 409)
    return {
      text: "The member or invitation state changed elsewhere. Refresh and try again.",
      tone: "danger",
    };
  return { text: `Member change failed (${error.status}).`, tone: "danger" };
}

/**
 * The Members section of Settings (W6): invite by verified email, pending
 * invitations, and the member list with role changes and removal. It was the
 * body of the old "Manage members" dialog.
 */
export function WorkspaceMembersSection() {
  const { session } = useAuthSession();
  const { workspace, refreshWorkspaces } = useWorkspaceContext();
  const {
    data: roster,
    error: membersError,
    mutate: mutateMembers,
  } = useWorkspaceMembers(session.user_id, workspace.id);
  const {
    data: invitations,
    error: invitationsError,
    mutate: mutateInvitations,
  } = useWorkspaceInvitations(session.user_id, workspace.id);
  const members = roster?.filter((member) => member.revoked_at == null);
  const [pending, setPending] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [message, setMessage] = React.useState<MemberMessage | null>(null);
  const [authorityWarning, setAuthorityWarning] =
    React.useState<MemberMessage | null>(null);
  const refreshedForbiddenError = React.useRef<unknown>(null);
  const forbiddenError =
    membersError instanceof ApiError && membersError.status === 403
      ? membersError
      : invitationsError instanceof ApiError && invitationsError.status === 403
        ? invitationsError
        : null;
  const activeAuthorityWarning =
    authorityWarning ??
    (forbiddenError ? operationError(forbiddenError) : null);

  React.useEffect(() => {
    if (!forbiddenError || refreshedForbiddenError.current === forbiddenError) {
      return;
    }
    refreshedForbiddenError.current = forbiddenError;
    void refreshWorkspaces().catch(() => {});
  }, [forbiddenError, refreshWorkspaces]);
  const [proposal, setProposal] = React.useState<MemberAction | null>(null);
  // A refresh while the confirmation is open can revoke or change this grant.
  const memberAction =
    proposal &&
    members?.some(
      (row) =>
        row.user.id === proposal.member.user.id &&
        row.authorization_version === proposal.member.authorization_version,
    )
      ? proposal
      : null;
  const emailInput = React.useRef<HTMLInputElement>(null);
  const keepAccess = React.useRef<HTMLButtonElement>(null);
  const returnFocus = React.useRef<HTMLElement | null>(null);
  const roleButtons = React.useRef(new Map<string, HTMLButtonElement>());

  const [invitation, dispatch] = useEffectReducer(
    invitationReducer,
    initialInvitation,
    (effect, dispatch) => {
      switch (effect.kind) {
        case "focusEmail":
          emailInput.current?.focus();
          break;
        case "reportError":
          if (effect.error instanceof ApiError && effect.error.status === 403) {
            void refreshWorkspaces().catch(() => {});
            setAuthorityWarning(operationError(effect.error));
          } else {
            setMessage(operationError(effect.error));
          }
          break;
        case "lookup": {
          const { requestId, snapshot } = effect;
          setMessage(null);
          void resolveWorkspaceInvitationCandidate(workspace.id, {
            email: snapshot.email,
          }).then(
            (candidate) => dispatch({ kind: "found", requestId, candidate }),
            (error: unknown) =>
              dispatch({
                kind: "lookupFailed",
                requestId,
                error,
                notFound: error instanceof ApiError && error.status === 404,
                forbidden: error instanceof ApiError && error.status === 403,
              }),
          );
          break;
        }
        case "send":
          setMessage(null);
          void createWorkspaceInvitation(workspace.id, effect.snapshot).then(
            async () => {
              dispatch({ kind: "sent" });
              setMessage({
                text: "Invitation sent. Access will begin only after it is accepted.",
                tone: "neutral",
              });
              try {
                await mutateInvitations();
              } catch (error) {
                setMessage(operationError(error));
              }
            },
            (error: unknown) =>
              dispatch({
                kind: "sendFailed",
                error,
                recipientChanged:
                  error instanceof ApiError && error.code === RECIPIENT_CHANGED,
                notFound: error instanceof ApiError && error.status === 404,
              }),
          );
          break;
      }
    },
  );
  const { email, role } =
    invitation.phase === "editing" ? invitation.draft : invitation.snapshot;
  const candidate =
    invitation.phase === "confirming" || invitation.phase === "sending"
      ? invitation.candidate
      : null;
  const sending = invitation.phase === "sending";
  const fieldError =
    invitation.phase === "editing" ? invitation.fieldError : undefined;

  const runRowMutation = async (
    key: string,
    operation: () => Promise<void>,
  ) => {
    if (activeAuthorityWarning || pending.has(key)) return;
    setPending((current) => new Set(current).add(key));
    setMessage(null);
    try {
      await operation();
    } catch (caught) {
      if (
        (caught instanceof ApiError && caught.status === 403) ||
        caught instanceof MemberListRefreshError
      ) {
        setAuthorityWarning(operationError(caught));
      } else {
        setMessage(operationError(caught));
      }
    } finally {
      setPending((current) => {
        const next = new Set(current);
        next.delete(key);
        return next;
      });
    }
  };

  const cancelInvitation = (invitationId: string) =>
    runRowMutation(`invite:${invitationId}`, async () => {
      try {
        await cancelWorkspaceInvitation(workspace.id, invitationId);
      } catch (error) {
        if (error instanceof ApiError && error.status === 403) {
          void refreshWorkspaces().catch(() => {});
        }
        throw error;
      }
      await mutateInvitations();
      setMessage({ text: "Invitation cancelled.", tone: "neutral" });
    });

  const confirmMemberAction = () => {
    if (!memberAction || !members) return;
    const { member } = memberAction;
    // The trigger will be disabled while the change is pending and may disappear.
    if (memberAction.kind === "remove") {
      const available = members.filter((row) => !pending.has(row.user.id));
      const index = available.findIndex(
        (row) => row.user.id === member.user.id,
      );
      const next = available[index + 1] ?? available[index - 1];
      returnFocus.current = next
        ? (roleButtons.current.get(next.user.id) ?? null)
        : emailInput.current;
    }
    setProposal(null);
    void runRowMutation(member.user.id, () =>
      executeMemberMutation(
        workspace.id,
        memberAction,
        mutateMembers,
        refreshWorkspaces,
      ),
    );
  };

  if (activeAuthorityWarning) {
    return (
      <div tabIndex={-1} ref={focusWarning}>
        <Notice tone={activeAuthorityWarning.tone}>
          {activeAuthorityWarning.text}
        </Notice>
      </div>
    );
  }

  return (
    <div className="grafy-dialog-stack">
      <form
        {...stylex.props(s.form)}
        onSubmit={(event) => {
          event.preventDefault();
          dispatch({ kind: "lookup" });
        }}
      >
        <label htmlFor="workspace-invite-email" {...stylex.props(s.formLabel)}>
          Verified email
          <input
            ref={emailInput}
            id="workspace-invite-email"
            type="email"
            required
            value={email}
            readOnly={sending}
            aria-invalid={fieldError ? true : undefined}
            aria-describedby={
              fieldError ? "workspace-invite-email-error" : undefined
            }
            onChange={(event) =>
              dispatch({ kind: "editEmail", email: event.target.value })
            }
            placeholder="person@example.com"
            {...stylex.props(s.formInput)}
          />
          {fieldError ? (
            <Notice id="workspace-invite-email-error" tone="danger">
              {t(fieldErrorMessages[fieldError])}
            </Notice>
          ) : null}
        </label>
        <Field
          label="Requested role"
          description={
            <span {...stylex.props(s.memberEmpty)}>
              {roleDescriptions[role]}
            </span>
          }
          xstyle={s.formField}
        >
          <Select
            value={role}
            options={roles.map((option) => ({
              value: option,
              label: option,
            }))}
            disabled={sending}
            onValueChange={(next) =>
              dispatch({ kind: "editRole", role: next as WorkspaceRole })
            }
            xstyle={phoneTouch.on}
          />
        </Field>
        <Button
          variant="primary"
          size="lg"
          type="submit"
          disabled={invitation.phase !== "editing"}
        >
          Find person
        </Button>
      </form>

      {candidate ? (
        <section
          {...stylex.props(s.invitationConfirm)}
          aria-label="Confirm invitation"
        >
          <strong>
            {candidate.recipient.display_name ?? candidate.recipient.email}
          </strong>
          <span {...stylex.props(s.invitationConfirmEmail)}>
            {candidate.recipient.email}
          </span>
          <p>
            Invite as <strong>{role}</strong>. The invitation expires in seven
            days and grants no access until accepted.
          </p>
          {role === "owner" ? (
            <Notice tone="warning">
              Owners can manage members and all workspace settings.
            </Notice>
          ) : null}
          <div {...stylex.props(s.invitationActions)}>
            <Button
              variant="secondary"
              size="lg"
              disabled={sending}
              onClick={() => dispatch({ kind: "back" })}
            >
              Back
            </Button>
            <Button
              variant="primary"
              size="lg"
              disabled={sending}
              onClick={() => dispatch({ kind: "send" })}
            >
              Send invitation
            </Button>
          </div>
        </section>
      ) : null}

      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
      {invitationsError ? (
        <Notice tone="danger">Pending invitations could not be loaded.</Notice>
      ) : null}
      {invitations?.length ? (
        <section>
          <h3>Pending invitations</h3>
          <div {...stylex.props(s.memberList)}>
            {invitations.map((invitation) => (
              <div {...stylex.props(s.memberRow)} key={invitation.id}>
                <div {...stylex.props(s.memberRowMain)}>
                  <strong {...stylex.props(s.memberRowName)}>
                    {invitation.recipient.display_name ??
                      invitation.recipient.email}
                  </strong>
                  <span {...stylex.props(s.memberRowDetail)}>
                    {invitation.recipient.email} · {invitation.role} · expires{" "}
                    {new Date(invitation.expires_at).toLocaleDateString()}
                  </span>
                </div>
                <Button
                  type="button"
                  variant="danger"
                  size="xs"
                  xstyle={[phoneTouch.on, s.memberRowRemove]}
                  aria-label={t("settings.members.cancelInvitation", {
                    person: personLabel(invitation.recipient),
                  })}
                  disabled={pending.has(`invite:${invitation.id}`)}
                  onClick={() => void cancelInvitation(invitation.id)}
                >
                  Cancel invitation
                </Button>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      {membersError ? (
        <Notice tone="danger">Members could not be loaded.</Notice>
      ) : null}
      {!members ? (
        <p {...stylex.props(s.memberEmpty)}>Loading members…</p>
      ) : members.length === 0 ? (
        <p {...stylex.props(s.memberEmpty)}>No members returned.</p>
      ) : (
        <div {...stylex.props(s.memberList)}>
          {members.map((member) => (
            <div {...stylex.props(s.memberRow)} key={member.user.id}>
              <div {...stylex.props(s.memberRowMain)}>
                <strong {...stylex.props(s.memberRowName)}>
                  {memberName(member)}
                </strong>
                <span {...stylex.props(s.memberRowDetail)}>
                  {member.user.email ?? "No email available"}
                </span>
                {member.role === "viewer" && member.user.active ? (
                  <Button
                    type="button"
                    variant="soft"
                    size="xs"
                    xstyle={[phoneTouch.on, s.reviewAction]}
                    aria-label={`${member.can_submit_decisions ? "Revoke" : "Grant"} review access for ${memberName(member)}`}
                    disabled={pending.has(member.user.id)}
                    onClick={(event) => {
                      returnFocus.current = event.currentTarget;
                      setProposal({ kind: "review", member });
                    }}
                  >
                    {member.can_submit_decisions
                      ? "Revoke review access"
                      : "Grant review access"}
                  </Button>
                ) : null}
              </div>
              <Select
                ref={(button) => {
                  if (button) roleButtons.current.set(member.user.id, button);
                  else roleButtons.current.delete(member.user.id);
                }}
                aria-label={`Role for ${memberName(member)}`}
                value={member.role}
                options={roles.map((option) => ({
                  value: option,
                  label: option,
                }))}
                disabled={pending.has(member.user.id)}
                onValueChange={(next) => {
                  returnFocus.current =
                    roleButtons.current.get(member.user.id) ?? null;
                  setProposal({
                    kind: "role",
                    member,
                    role: next as WorkspaceRole,
                  });
                }}
                xstyle={[phoneTouch.on, s.memberRowSelect]}
              />
              <Button
                type="button"
                variant="danger"
                size="xs"
                xstyle={[phoneTouch.on, s.memberRowRemove]}
                disabled={pending.has(member.user.id)}
                aria-label={t("settings.members.remove", {
                  person: personLabel(member.user),
                })}
                onClick={(event) => {
                  returnFocus.current = event.currentTarget;
                  setProposal({ kind: "remove", member });
                }}
              >
                Remove
              </Button>
            </div>
          ))}
        </div>
      )}

      <Dialog
        open={memberAction !== null}
        onOpenChange={(open) => {
          if (!open) setProposal(null);
        }}
      >
        <DialogContent
          size="compact"
          className={stylex.props(s.confirmation).className}
          role="alertdialog"
          initialFocus={keepAccess}
          finalFocus={() =>
            returnFocus.current?.isConnected &&
            !returnFocus.current.matches(":disabled")
              ? returnFocus.current
              : emailInput.current
          }
        >
          <DialogHeader>
            <DialogTitle className={stylex.props(s.confirmTitle).className}>
              {memberAction && memberActionTitle(memberAction)}
            </DialogTitle>
          </DialogHeader>
          <DialogBody>
            <DialogDescription>
              {memberAction?.member.user.email &&
              memberAction.member.user.display_name ? (
                <span {...stylex.props(s.confirmEmail)}>
                  {memberAction.member.user.email}
                </span>
              ) : null}
              {memberAction && describeMemberAction(memberAction)}
            </DialogDescription>
            <div {...stylex.props(s.invitationActions, s.confirmActions)}>
              <Button
                ref={keepAccess}
                variant="secondary"
                size="lg"
                onClick={() => setProposal(null)}
              >
                {t("settings.members.keep")}
              </Button>
              <Button
                type="button"
                variant="danger"
                size="lg"
                onClick={confirmMemberAction}
              >
                {t("settings.members.confirm")}
              </Button>
            </div>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}
