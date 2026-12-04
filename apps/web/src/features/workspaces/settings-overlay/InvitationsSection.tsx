"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { useRouter } from "next/navigation";
import { useSWRConfig } from "swr";

import { Button } from "@/components/ui/button";
import { Notice, type NoticeTone } from "@/components/ui/notice";
import { phoneTouch } from "@/components/ui/touch-target";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useMyWorkspaceInvitations } from "@/hooks/use-api";
import {
  acceptWorkspaceInvitation,
  declineWorkspaceInvitation,
  type WorkspaceRole,
} from "@/lib/api";
import { formatDate, t, type MessageKey } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { workspaceProjectsPath } from "./settings-sections";

const s = stylex.create({
  root: { display: "grid", alignContent: "start", gap: "12px" },
  intro: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
    lineHeight: 1.5,
  },
  list: {
    display: "grid",
    margin: 0,
    padding: 0,
    listStyle: "none",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    overflow: "hidden",
  },
  row: {
    display: "grid",
    gap: "10px",
    padding: "12px 16px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: {
      default: tokens.colorDivider,
      ":first-child": "transparent",
    },
    backgroundColor: tokens.colorSurface,
  },
  name: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
  },
  sentence: {
    margin: 0,
    color: tokens.colorText,
    fontSize: tokens.fontSizeMd,
    lineHeight: 1.5,
  },
  meta: { color: tokens.colorSubtle, fontSize: tokens.fontSizeSm },
  actions: { display: "flex", gap: "8px", flexWrap: "wrap" },
  muted: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
  },
});

const ROLE_SENTENCE = {
  viewer: "settings.invitations.roleSentence.viewer",
  editor: "settings.invitations.roleSentence.editor",
  owner: "settings.invitations.roleSentence.owner",
} as const satisfies Record<WorkspaceRole, MessageKey>;

type InvitationMessage = { text: string; tone: NoticeTone };

/**
 * Settings › Invitations (W6): the invitations waiting for this account. The
 * raw role becomes a sentence (C18); Accept lands on that Workspace's Projects.
 */
export function InvitationsSection() {
  const router = useRouter();
  const { session } = useAuthSession();
  const { mutate: mutateCache } = useSWRConfig();
  const {
    data: invitations,
    error,
    mutate,
  } = useMyWorkspaceInvitations(session.user_id);
  const [busyId, setBusyId] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<InvitationMessage | null>(null);

  const accept = async (invitationId: string) => {
    setBusyId(invitationId);
    setMessage(null);
    try {
      const workspace = await acceptWorkspaceInvitation(invitationId);
      await mutate();
      await mutateCache(["workspaces", session.user_id]);
      router.push(workspaceProjectsPath(workspace.slug));
    } catch {
      setMessage({
        text: t("settings.invitations.acceptFailed"),
        tone: "danger",
      });
    } finally {
      setBusyId(null);
    }
  };

  const decline = async (invitationId: string) => {
    setBusyId(invitationId);
    setMessage(null);
    try {
      await declineWorkspaceInvitation(invitationId);
      await mutate();
      setMessage({ text: t("settings.invitations.declined"), tone: "neutral" });
    } catch {
      setMessage({
        text: t("settings.invitations.declineFailed"),
        tone: "danger",
      });
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div {...stylex.props(s.root)}>
      <p {...stylex.props(s.intro)}>{t("settings.invitations.intro")}</p>
      {error ? (
        <Notice tone="danger">{t("settings.invitations.loadFailed")}</Notice>
      ) : !invitations ? (
        <p role="status" {...stylex.props(s.muted)}>
          {t("settings.invitations.loading")}
        </p>
      ) : invitations.length === 0 ? (
        <p {...stylex.props(s.muted)}>{t("settings.invitations.empty")}</p>
      ) : (
        <ul {...stylex.props(s.list)}>
          {invitations.map((invitation) => (
            <li key={invitation.id} {...stylex.props(s.row)}>
              <strong {...stylex.props(s.name)}>
                {invitation.workspace.name}
              </strong>
              <p {...stylex.props(s.sentence)}>
                {t("settings.invitations.role", {
                  inviter:
                    invitation.invited_by.display_name ??
                    invitation.invited_by.email ??
                    t("settings.invitations.inviterFallback"),
                  workspace: invitation.workspace.name,
                  roleSentence: t(ROLE_SENTENCE[invitation.role]),
                })}
              </p>
              <span {...stylex.props(s.meta)}>
                {t("settings.invitations.expires", {
                  date: formatDate(new Date(invitation.expires_at)),
                })}
              </span>
              <div {...stylex.props(s.actions)}>
                <Button
                  variant="secondary"
                  size="md"
                  xstyle={phoneTouch.on}
                  disabled={busyId === invitation.id}
                  onClick={() => void decline(invitation.id)}
                >
                  {t("settings.invitations.decline")}
                </Button>
                <Button
                  variant="primary"
                  size="md"
                  xstyle={phoneTouch.on}
                  disabled={busyId === invitation.id}
                  onClick={() => void accept(invitation.id)}
                >
                  {t("settings.invitations.accept")}
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {message ? <Notice tone={message.tone}>{message.text}</Notice> : null}
    </div>
  );
}
