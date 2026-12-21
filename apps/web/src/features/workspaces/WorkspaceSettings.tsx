"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Check,
  Clipboard,
  Clock3,
  KeyRound,
  SlidersHorizontal,
  Trash2,
  Users,
} from "lucide-react";
import useSWR from "swr";

import { Button, IconButton } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { phoneTouch } from "@/components/ui/touch-target";
import {
  createPersonalAccessToken,
  listPersonalAccessTokens,
  revokePersonalAccessToken,
  type PersonalAccessToken,
  type PersonalAccessTokenCreateRequest,
} from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import {
  useWorkspaceContext,
  workspaceCanManageMembers,
  workspaceDisplayName,
} from "./workspace-context";
import { WorkspaceMcp } from "./WorkspaceMcp";
import { WorkspacePacks } from "./WorkspacePacks";
import { WorkspaceCredentials } from "./WorkspaceCredentials";
import { WorkspaceMembersSection } from "./WorkspaceMembersDialog";
import { workspaceSettingsStyles as settings } from "./workspace-settings.styles";

type ExpiryDays = "1" | "7" | "30";
type TokenPurpose = "graph-automation";

/** The sections whose bodies live here; Teams and Invitations live in `settings-overlay/`. */
export type WorkspaceSettingsSection =
  "general" | "members" | "keys" | "packs" | "tokens" | "mcp";

type TokenPurposeOption = {
  id: TokenPurpose;
  label: string;
  defaultTokenLabel: string;
  scopes: PersonalAccessTokenCreateRequest["scopes"];
};

const tokenPurposeOptions = [
  {
    id: "graph-automation",
    label: "Graph automation",
    defaultTokenLabel: "Graph automation",
    scopes: [
      "view_project",
      "view_artifacts",
      "view_runs",
      "create_project",
      "edit_project",
      "checkpoint_project",
      "start_run",
      "cancel_run",
      "manage_secrets",
    ],
  },
] satisfies readonly TokenPurposeOption[];

const dayInMilliseconds = 24 * 60 * 60 * 1_000;
const dateFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

function formatTimestamp(value: string): string {
  return dateFormatter.format(new Date(value));
}

function tokenState(
  token: PersonalAccessToken,
  now: number,
): { label: string; state: "active" | "expired" | "revoked" } {
  if (token.revoked_at) return { label: "Revoked", state: "revoked" };
  if (Date.parse(token.expires_at) <= now) {
    return { label: "Expired", state: "expired" };
  }
  return { label: "Active", state: "active" };
}

/**
 * One Settings section's body (W6). The overlay (`settings-overlay/`) owns the
 * frame, the section nav, closing and Escape; this draws only the content.
 */
export function WorkspaceSettings({
  section,
  initialProvider,
}: {
  section: WorkspaceSettingsSection;
  /** A provider preset to open "Add key" with (the one-shot `?provider=`). */
  initialProvider?: string | null;
}) {
  const { workspace } = useWorkspaceContext();
  switch (section) {
    case "general":
      return <GeneralSection />;
    case "members":
      return workspace.kind === "shared" ? (
        <MembersSection />
      ) : (
        <GeneralSection />
      );
    case "keys":
      return (
        <WorkspaceCredentials
          workspaceId={workspace.id}
          canManage={workspace.capabilities.includes("manage_secrets")}
          canView={workspace.capabilities.includes("view_project")}
          initialProvider={initialProvider ?? undefined}
        />
      );
    case "packs":
      return <WorkspacePacks key={workspace.id} workspace={workspace} />;
    case "tokens":
      return <TokensSection />;
    case "mcp":
      return <WorkspaceMcp />;
  }
}

function GeneralSection() {
  const { workspace } = useWorkspaceContext();
  const label = workspaceDisplayName(workspace);
  return (
    <section
      id="general"
      {...stylex.props(settings.section)}
      aria-labelledby="workspace-details-heading"
    >
      <div {...stylex.props(settings.sectionHeading)}>
        <div>
          <h2
            id="workspace-details-heading"
            {...stylex.props(settings.headingTitle)}
          >
            General
          </h2>
          <p {...stylex.props(settings.headingText)}>
            The workspace these settings apply to.
          </p>
        </div>
        <SlidersHorizontal
          size={18}
          aria-hidden="true"
          {...stylex.props(settings.headingIcon)}
        />
      </div>
      <dl {...stylex.props(settings.details)}>
        <div {...stylex.props(settings.detailsRow)}>
          <div {...stylex.props(settings.detailsLabelGroup)}>
            <dt {...stylex.props(settings.detailsTerm)}>Name</dt>
            <p {...stylex.props(settings.detailsHint)}>
              Shown in the workspace switcher and project lists.
            </p>
          </div>
          <dd {...stylex.props(settings.detailsValue)}>{label}</dd>
        </div>
        <div {...stylex.props(settings.detailsRow)}>
          <div {...stylex.props(settings.detailsLabelGroup)}>
            <dt {...stylex.props(settings.detailsTerm)}>Type</dt>
            <p {...stylex.props(settings.detailsHint)}>
              Personal workspaces stay private; shared workspaces collaborate
              with a team.
            </p>
          </div>
          <dd {...stylex.props(settings.detailsBadge)}>
            {workspace.kind === "personal" ? "Personal" : "Shared"}
          </dd>
        </div>
      </dl>
    </section>
  );
}

function MembersSection() {
  const { workspace } = useWorkspaceContext();
  const canManageMembers = workspaceCanManageMembers(workspace);
  return (
    <section
      id="members"
      {...stylex.props(settings.section)}
      aria-labelledby="workspace-access-heading"
    >
      <div {...stylex.props(settings.sectionHeading)}>
        <div>
          <h2
            id="workspace-access-heading"
            {...stylex.props(settings.headingTitle)}
          >
            Members
          </h2>
          <p {...stylex.props(settings.headingText)}>
            Control who can work in this workspace and what they can do.
          </p>
        </div>
        <Users
          size={18}
          aria-hidden="true"
          {...stylex.props(settings.headingIcon)}
        />
      </div>
      {canManageMembers ? (
        <WorkspaceMembersSection />
      ) : (
        <p {...stylex.props(settings.muted)}>Only owners can change this.</p>
      )}
    </section>
  );
}

function TokensSection() {
  const { workspace } = useWorkspaceContext();
  const availableTokenPurposes = tokenPurposeOptions.filter((purpose) =>
    purpose.scopes.every((scope) => workspace.capabilities.includes(scope)),
  );
  const {
    data: tokens,
    error: tokensError,
    isLoading: tokensLoading,
    mutate: mutateTokens,
  } = useSWR(["personal-access-tokens", workspace.id], ([, workspaceId]) =>
    listPersonalAccessTokens(workspaceId),
  );
  const selectedTokenPurpose = availableTokenPurposes[0] ?? null;
  const [tokenLabel, setTokenLabel] = React.useState(
    () => availableTokenPurposes[0]?.defaultTokenLabel ?? "",
  );
  const [expiryDays, setExpiryDays] = React.useState<ExpiryDays>("7");
  const [creating, setCreating] = React.useState(false);
  const [revokingId, setRevokingId] = React.useState<string | null>(null);
  const [message, setMessage] = React.useState<string | null>(null);
  const [createdToken, setCreatedToken] = React.useState<{
    label: string;
    token: string;
  } | null>(null);
  const [copied, setCopied] = React.useState(false);
  const [renderedAt, setRenderedAt] = React.useState(Date.now);

  React.useEffect(() => {
    let timer: number | undefined;
    function refreshClock() {
      window.clearTimeout(timer);
      const now = Date.now();
      setRenderedAt(now);
      let nearest = Infinity;
      for (const token of tokens ?? []) {
        if (token.revoked_at) continue;
        const expires = Date.parse(token.expires_at);
        if (expires > now) nearest = Math.min(nearest, expires);
      }
      if (nearest !== Infinity) {
        // Long-lived tokens can exceed the browser’s signed 32-bit timer limit.
        timer = window.setTimeout(
          refreshClock,
          Math.min(nearest - now, 2_147_483_647),
        );
      }
    }
    function onVisibilityChange() {
      if (document.visibilityState !== "visible") return;
      refreshClock();
      void mutateTokens();
    }
    refreshClock();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [tokens, mutateTokens]);

  const createToken = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalizedLabel = tokenLabel.trim();
    if (!normalizedLabel || !selectedTokenPurpose) return;
    setCreating(true);
    setMessage(null);
    setCreatedToken(null);
    setCopied(false);
    try {
      const created = await createPersonalAccessToken(workspace.id, {
        label: normalizedLabel,
        scopes: selectedTokenPurpose.scopes,
        expires_at: new Date(
          Date.now() + Number(expiryDays) * dayInMilliseconds,
        ).toISOString(),
      });
      setCreatedToken({ label: created.label, token: created.token });
      await mutateTokens(
        (current) => (current ? [created, ...current] : [created]),
        { revalidate: false },
      );
    } catch (error) {
      setMessage(
        error instanceof ApiError && error.status === 422
          ? error.detail
          : "The token could not be created.",
      );
    } finally {
      setCreating(false);
    }
  };

  const copyToken = async () => {
    if (!createdToken) return;
    try {
      await navigator.clipboard.writeText(createdToken.token);
      setCopied(true);
    } catch {
      setMessage("The token could not be copied. Select it and copy manually.");
    }
  };

  const revokeToken = async (token: PersonalAccessToken) => {
    if (
      !window.confirm(
        `Revoke “${token.label}”? Anything using this token will stop working.`,
      )
    ) {
      return;
    }
    setRevokingId(token.id);
    setMessage(null);
    try {
      await revokePersonalAccessToken(workspace.id, token.id);
      await mutateTokens();
    } catch {
      setMessage("The token could not be revoked.");
    } finally {
      setRevokingId(null);
    }
  };

  return (
    <section
      id="access-tokens"
      {...stylex.props(settings.section)}
      aria-labelledby="workspace-token-heading"
    >
      <div {...stylex.props(settings.sectionHeading)}>
        <div>
          <h2
            id="workspace-token-heading"
            {...stylex.props(settings.headingTitle)}
          >
            Access tokens
          </h2>
          <p {...stylex.props(settings.headingText)}>
            Authenticate command-line and automated workflows without using your
            browser session.
          </p>
        </div>
        <KeyRound
          size={18}
          aria-hidden="true"
          {...stylex.props(settings.headingIcon)}
        />
      </div>

      {selectedTokenPurpose ? (
        <div {...stylex.props(settings.tokenFormCard)}>
          <form
            {...stylex.props(settings.tokenForm)}
            onSubmit={(event) => void createToken(event)}
          >
            <Field label="Label">
              <TextInput
                value={tokenLabel}
                maxLength={160}
                onChange={(event) => setTokenLabel(event.currentTarget.value)}
                xstyle={phoneTouch.on}
              />
            </Field>
            <Field label="Expires in">
              <Select
                value={expiryDays}
                xstyle={phoneTouch.on}
                options={[
                  { value: "1", label: "1 day" },
                  { value: "7", label: "7 days" },
                  { value: "30", label: "30 days" },
                ]}
                onValueChange={(value) => {
                  if (value === "1" || value === "7" || value === "30") {
                    setExpiryDays(value);
                  }
                }}
              />
            </Field>
            <Button
              type="submit"
              variant="primary"
              size="md"
              xstyle={[phoneTouch.on, settings.tokenFormButton]}
              disabled={creating || tokenLabel.trim() === ""}
            >
              {creating ? "Creating…" : "Create token"}
            </Button>
          </form>
        </div>
      ) : (
        <p {...stylex.props(settings.muted)}>
          Your role does not allow the supported automation workflows in this
          workspace.
        </p>
      )}

      {createdToken ? (
        <Notice
          tone="neutral"
          xstyle={settings.tokenMessage}
          action={
            <IconButton
              label="Copy personal access token"
              title="Copy token"
              variant="soft"
              size="md"
              onClick={() => void copyToken()}
            >
              {copied ? (
                <Check size={16} aria-hidden="true" />
              ) : (
                <Clipboard size={16} aria-hidden="true" />
              )}
            </IconButton>
          }
        >
          <strong>Copy this token now</strong>{" "}
          <span>
            {createdToken.label} will not be shown again after you leave this
            page.
          </span>
          <code {...stylex.props(settings.tokenSecret)}>
            {createdToken.token}
          </code>
        </Notice>
      ) : null}

      {message ? (
        <Notice tone="danger" xstyle={settings.tokenMessage}>
          {message}
        </Notice>
      ) : null}

      {tokensLoading ? (
        <p {...stylex.props(settings.muted)}>Loading tokens…</p>
      ) : tokensError ? (
        <Notice
          tone="danger"
          xstyle={settings.tokenMessage}
          action={
            <Button
              variant="secondary"
              size="xs"
              onClick={() => void mutateTokens()}
            >
              Retry
            </Button>
          }
        >
          Tokens could not be loaded.
        </Notice>
      ) : tokens?.length ? (
        <div {...stylex.props(settings.tokenList)}>
          {tokens.map((token) => {
            const status = tokenState(token, renderedAt);
            return (
              <div {...stylex.props(settings.tokenRow)} key={token.id}>
                <div {...stylex.props(settings.tokenRowMain)}>
                  <div {...stylex.props(settings.tokenRowMainLine)}>
                    <strong {...stylex.props(settings.tokenRowLabel)}>
                      {token.label}
                    </strong>
                    <span
                      {...stylex.props(settings.tokenStatus)}
                      data-state={status.state}
                    >
                      {status.label}
                    </span>
                  </div>
                  <code {...stylex.props(settings.tokenRowPrefix)}>
                    {token.public_prefix}…
                  </code>
                </div>
                <div {...stylex.props(settings.tokenMeta)}>
                  <span {...stylex.props(settings.tokenMetaWhen)}>
                    <Clock3 size={13} aria-hidden="true" />{" "}
                    {status.state === "expired" ? "Expired" : "Expires"}{" "}
                    {formatTimestamp(token.expires_at)}
                  </span>
                </div>
                <IconButton
                  label={`Revoke ${token.label}`}
                  title="Revoke token"
                  variant="danger"
                  size="sm"
                  xstyle={settings.tokenRowAction}
                  disabled={
                    status.state !== "active" || revokingId === token.id
                  }
                  onClick={() => void revokeToken(token)}
                >
                  <Trash2 size={15} aria-hidden="true" />
                </IconButton>
              </div>
            );
          })}
        </div>
      ) : (
        <p {...stylex.props(settings.muted)}>
          No personal access tokens for this workspace.
        </p>
      )}
    </section>
  );
}
