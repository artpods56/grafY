"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowLeft,
  Check,
  CircleDashed,
  LoaderCircle,
  Plus,
  RefreshCw,
  User,
  Workflow,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  CredentialBadge,
  CredentialCallout,
  VerificationBadge,
  VerificationDot,
} from "@/features/credentials/CredentialBadge";
import { CredentialForm } from "@/features/credentials/CredentialForm";
import {
  credentialFieldLabel,
  credentialSourceDescription,
  credentialSourceLabel,
  credentialStatusLabel,
  credentialStatusTone,
  providerDisplayName,
} from "@/features/credentials/credential-display";
import { inferPreset } from "@/features/credentials/provider-presets";
import { ProviderIcon } from "@/features/credentials/ProviderIcon";
import { useCredentialAction } from "@/features/credentials/useCredentialAction";
import {
  reverifyCredential,
  type Credential,
  type NodeCredentialStatus,
} from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";
import type { NodeCredentialSelection } from "../../authoring/node-secrets";
import type { CellSecretInputSpec } from "../cell-contracts";
import {
  CONNECTION_GROUP_LABEL,
  connectionRows,
  credentialDetail,
  type ConnectionIcon,
  type ConnectionRow,
  type ConnectionScope,
} from "./vault-connections";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const styles = stylex.create({
  slot: { display: "grid", gap: "10px", minWidth: 0 },
  header: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
  },
  title: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  /** The connection that runs this node now: the answer the slot leads with. */
  active: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: "10px",
    padding: "10px 12px",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurfaceElevated,
    boxShadow: `inset 0 1px 0 light-dark(rgba(255, 255, 255, 0.92), rgba(255, 255, 255, 0.14)), inset 0 0 0 1px ${tokens.colorBorder}, ${tokens.shadowNode}`,
  },
  activeText: { minWidth: 0, display: "grid", gap: "3px" },
  activeLabel: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  activeLabelEmpty: { color: tokens.colorMuted, fontWeight: 500 },
  activeDetail: {
    minWidth: 0,
    margin: 0,
    overflow: "hidden",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  activeAside: { display: "flex", alignItems: "center", gap: "4px" },
  /** The config the stored key is bound to, read-only above the picker. */
  binding: {
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
    overflowWrap: "anywhere",
  },
  mono: {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    letterSpacing: "0.02em",
  },
  list: {
    minWidth: 0,
    display: "grid",
    gap: "2px",
    padding: "6px",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurfaceSunken,
    boxShadow: `inset 0 1px 2px light-dark(rgba(15, 23, 42, 0.06), rgba(0, 0, 0, 0.45)), inset 0 0 0 1px ${tokens.colorBorder}`,
  },
  groupLabel: {
    margin: 0,
    paddingBlock: "8px 3px",
    paddingInline: "8px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    letterSpacing: "0.02em",
  },
  row: {
    height: "auto",
    minWidth: 0,
    width: "100%",
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto 14px",
    alignItems: "center",
    columnGap: "10px",
    paddingBlock: "7px",
    paddingInline: "8px",
    borderRadius: tokens.radiusMd,
    textAlign: "start",
    lineHeight: 1.3,
    whiteSpace: "normal",
  },
  rowActive: {
    backgroundColor: tokens.colorSurfaceElevated,
    boxShadow: `inset 0 1px 0 light-dark(rgba(255, 255, 255, 0.92), rgba(255, 255, 255, 0.14)), inset 0 0 0 1px ${tokens.colorBorder}, ${tokens.shadowNode}`,
  },
  rowText: { minWidth: 0, display: "grid", gap: "1px" },
  rowLabel: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowDetail: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 400,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowMark: { display: "inline-grid", placeItems: "center", width: "14px" },
  defaultIcon: {
    display: "inline-grid",
    placeItems: "center",
    width: "24px",
    height: "24px",
    color: tokens.colorMuted,
  },
  scope: { display: "grid", gap: "3px" },
  helper: {
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
  },
  addHeader: { display: "flex", alignItems: "center", gap: "6px" },
  spinner: {
    animationName: spin,
    animationDuration: {
      default: "900ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  },
});

const SCOPE_HELP: Record<ConnectionScope, string> = {
  personal: "Your pick applies to your own runs only.",
  shared:
    "Default for everyone who runs this graph, unless they pick their own.",
};

type Operation =
  | { kind: "verify" }
  | { kind: "select"; selection: NodeCredentialSelection }
  | { kind: "adopt"; credential: Credential };

function RowIcon({ icon }: { icon: ConnectionIcon }) {
  if (icon === "graph" || icon === "user" || icon === "none") {
    const Icon =
      icon === "graph" ? Workflow : icon === "user" ? User : CircleDashed;
    return (
      <span aria-hidden="true" {...stylex.props(styles.defaultIcon)}>
        <Icon size={14} />
      </span>
    );
  }
  return <ProviderIcon name={icon} framed />;
}

function activeLabel(status: NodeCredentialStatus): string | null {
  if (status.effective_credential_label) {
    return status.effective_credential_label;
  }
  switch (status.effective_source) {
    case "deployment_default":
      return "Server key";
    case "inline_legacy":
      return "Key saved on this node";
    case "none":
      return null;
    default:
      return "Selected key";
  }
}

function activeIcon(
  status: NodeCredentialStatus,
  effective: Credential | undefined,
  ready: boolean,
): ConnectionIcon {
  if (!ready) return "none";
  if (effective)
    return inferPreset(effective.provider_kind, effective.base_url).icon;
  switch (status.effective_source) {
    case "deployment_default":
      return "server";
    case "inline_legacy":
      return "key";
    case "none":
      return "none";
    default:
      return inferPreset(status.provider_kind, null).icon;
  }
}

/**
 * One vault-backed key of a node: the connection that runs it now, one list of
 * every connection it could run with — the workspace's, the person's own, and
 * the server's — and a switch between picking for one's own runs and setting
 * the graph's default. "Add connection" swaps the list for the add flow.
 */
export function CellVaultCredential({ input }: { input: CellSecretInputSpec }) {
  const vault = input.vault;
  const [scope, setScope] = React.useState<ConnectionScope>(
    vault && !vault.canSelectPersonal ? "shared" : "personal",
  );
  const [view, setView] = React.useState<"pick" | "add">("pick");
  const [saved, setSaved] = React.useState<Credential | null>(null);
  const [state, dispatch] = useCredentialAction(
    async (operation: Operation) => {
      if (!vault) return;
      if (operation.kind === "select") {
        await vault.select(operation.selection);
        return;
      }
      if (operation.kind === "adopt") {
        const { credential } = operation;
        // A new Shared key becomes the graph's default when this person may
        // set it, and their own override steps aside so the card runs it.
        if (credential.scope === "shared" && vault.canEditShared) {
          await vault.select({
            scope: "shared",
            binding: { mode: "credential", credential_id: credential.id },
          });
          if (
            vault.canSelectPersonal &&
            vault.status.personal_override_mode !== "none"
          ) {
            await vault.select({
              scope: "personal",
              binding: { mode: "none" },
            });
          }
        } else if (vault.canSelectPersonal) {
          await vault.select({
            scope: "personal",
            binding: { mode: "credential", credential_id: credential.id },
          });
        }
        await vault.refresh();
        return `Now using “${credential.label}”.`;
      }
      const selected = vault.credentials.find(
        (credential) => credential.id === vault.status.effective_credential_id,
      );
      if (
        selected &&
        (selected.scope === "personal" || vault.canManageShared)
      ) {
        const location =
          selected.scope === "shared"
            ? { scope: selected.scope, workspaceId: vault.workspaceId }
            : { scope: selected.scope };
        const result = await reverifyCredential(location, selected.id);
        await vault.refresh();
        return (
          result.verification_message ??
          credentialStatusLabel[result.verification_status]
        );
      }
      return (await vault.verify()).message;
    },
  );
  if (!vault) return null;
  const { status, credentials } = vault;
  const busy = state.kind === "pending";
  const unavailable = !input.ready || busy;
  const verifying = busy && state.id === "verify";
  const effective = credentials.find(
    (credential) => credential.id === status.effective_credential_id,
  );
  const canPickScope = vault.canEditShared && vault.canSelectPersonal;
  const activeScope: ConnectionScope = !vault.canEditShared
    ? "personal"
    : !vault.canSelectPersonal
      ? "shared"
      : scope;
  const canPick = vault.canSelectPersonal || vault.canEditShared;
  const rows = connectionRows({ scope: activeScope, status, credentials });
  const source = status.effective_source;
  const label = input.ready ? activeLabel(status) : null;
  const detail = !input.ready
    ? "Save the node settings to change its credential."
    : [
        effective ? credentialDetail(effective) : null,
        credentialSourceLabel[source],
      ]
        .filter(Boolean)
        .join(" · ");
  const canReverify =
    input.ready &&
    vault.canSelectPersonal &&
    status.configured &&
    status.supports_verification;
  const canAdd = input.ready && vault.canSelectPersonal;

  const boundFields = Object.entries(vault.provider.defaults ?? {}).filter(
    ([, value]) => value.trim().length > 0,
  );

  function pick(row: ConnectionRow) {
    if (!row.selection || row.active || row.disabled) return;
    dispatch({
      kind: "start",
      id: row.selection.scope,
      operation: { kind: "select", selection: row.selection },
    });
  }

  const header = (
    <div {...stylex.props(styles.header)}>
      <span {...stylex.props(styles.title)}>{input.title}</span>
      <CredentialBadge tone="outline">
        {providerDisplayName(vault.provider.kind)}
      </CredentialBadge>
    </div>
  );

  if (view === "add" && canAdd) {
    return (
      <section
        aria-label={input.title}
        data-vault-credential={input.name}
        data-vault-view="add"
        {...stylex.props(styles.slot)}
      >
        <div {...stylex.props(styles.addHeader)}>
          <Button
            type="button"
            size="sm"
            variant="ghost"
            onClick={() => setView("pick")}
          >
            <ArrowLeft size={13} aria-hidden="true" />
            Back
          </Button>
          <span {...stylex.props(styles.title)}>
            New connection · {input.title}
          </span>
        </div>
        <CredentialForm
          layout="stack"
          startOpen
          workspaceId={vault.workspaceId}
          keyLabel={input.title}
          providers={[
            {
              ...vault.provider,
              supportsVerification: status.supports_verification,
            },
          ]}
          scopes={vault.canManageShared ? ["personal", "shared"] : ["personal"]}
          onCancel={() => setView("pick")}
          onSaved={async (credential) => {
            setSaved(credential);
            setView("pick");
            dispatch({
              kind: "start",
              id: "adopt",
              operation: { kind: "adopt", credential },
            });
          }}
        />
      </section>
    );
  }

  const groups = (["default", "workspace", "personal", "server"] as const)
    .map((group) => ({
      group,
      rows: rows.filter((row) => row.group === group),
    }))
    .filter(({ rows }) => rows.length > 0);

  return (
    <section
      aria-label={input.title}
      data-vault-credential={input.name}
      data-vault-view="pick"
      {...stylex.props(styles.slot)}
    >
      {header}
      {boundFields.length > 0 && (
        <p data-credential-bindings="true" {...stylex.props(styles.binding)}>
          {boundFields.map(([field, value], index) => (
            <React.Fragment key={field}>
              {index > 0 ? " · " : null}
              {credentialFieldLabel(field)}:{" "}
              <span {...stylex.props(styles.mono)}>{value}</span>
            </React.Fragment>
          ))}
        </p>
      )}

      <div data-credential-source={source} {...stylex.props(styles.active)}>
        <RowIcon icon={activeIcon(status, effective, input.ready)} />
        <div {...stylex.props(styles.activeText)}>
          <span
            title={label ?? undefined}
            {...stylex.props(
              styles.activeLabel,
              label ? null : styles.activeLabelEmpty,
            )}
          >
            {label ?? (input.ready ? "No key selected" : "Save node first")}
          </span>
          <p
            title={
              input.ready ? credentialSourceDescription[source] : undefined
            }
            {...stylex.props(styles.activeDetail)}
          >
            {detail}
          </p>
        </div>
        <div {...stylex.props(styles.activeAside)}>
          {input.ready && status.effective_verification_status && (
            <VerificationBadge status={status.effective_verification_status} />
          )}
          {canReverify && (
            <IconButton
              label={`Re-verify ${input.title}`}
              title="Re-verify with the provider"
              size="sm"
              variant="ghost"
              disabled={unavailable}
              onClick={() =>
                dispatch({
                  kind: "start",
                  id: "verify",
                  operation: { kind: "verify" },
                })
              }
            >
              {verifying ? (
                <LoaderCircle
                  size={14}
                  aria-hidden="true"
                  {...stylex.props(styles.spinner)}
                />
              ) : (
                <RefreshCw size={14} aria-hidden="true" />
              )}
            </IconButton>
          )}
        </div>
      </div>

      {status.shared_credential_missing && (
        <CredentialCallout tone="danger" title="Shared key missing">
          The graph&apos;s shared key was removed or is unavailable.
        </CredentialCallout>
      )}
      {saved && (
        <CredentialCallout
          tone={credentialStatusTone(saved.verification_status)}
          title={`Saved “${saved.label}”`}
        >
          {saved.verification_message ??
            credentialStatusLabel[saved.verification_status]}
        </CredentialCallout>
      )}
      {state.kind === "failed" && (
        <CredentialCallout tone="danger" title="Failed">
          {state.message}
        </CredentialCallout>
      )}
      {state.kind === "complete" && (
        <p role="status" {...stylex.props(styles.helper)}>
          {state.message}
        </p>
      )}

      {canPick && (
        <div {...stylex.props(styles.scope)}>
          {canPickScope && (
            <Checkbox
              size="sm"
              label="Set as graph default for everyone"
              checked={activeScope === "shared"}
              onCheckedChange={(checked) =>
                setScope(checked ? "shared" : "personal")
              }
            />
          )}
          <p {...stylex.props(styles.helper)}>{SCOPE_HELP[activeScope]}</p>
        </div>
      )}

      {canPick && (
        <div
          role="radiogroup"
          aria-label={`${input.title} connection`}
          aria-disabled={unavailable || undefined}
          data-connection-scope={activeScope}
          {...stylex.props(styles.list)}
        >
          {groups.map(({ group, rows }) => (
            <React.Fragment key={group}>
              {group !== "default" && (
                <p
                  data-connection-group={group}
                  {...stylex.props(styles.groupLabel)}
                >
                  {CONNECTION_GROUP_LABEL[group]}
                </p>
              )}
              {rows.map((row) => (
                <Button
                  key={row.id}
                  type="button"
                  variant="ghost"
                  role="radio"
                  aria-checked={row.active}
                  data-connection={row.id}
                  title={row.reason}
                  disabled={unavailable || row.disabled}
                  xstyle={[styles.row, row.active && styles.rowActive]}
                  onClick={() => pick(row)}
                >
                  <RowIcon icon={row.icon} />
                  <span {...stylex.props(styles.rowText)}>
                    <span {...stylex.props(styles.rowLabel)}>{row.label}</span>
                    {row.detail && (
                      <span {...stylex.props(styles.rowDetail)}>
                        {row.detail}
                      </span>
                    )}
                  </span>
                  {row.verification ? (
                    <VerificationDot status={row.verification} />
                  ) : (
                    <span />
                  )}
                  <span {...stylex.props(styles.rowMark)}>
                    {row.active ? <Check size={14} aria-hidden="true" /> : null}
                  </span>
                </Button>
              ))}
            </React.Fragment>
          ))}
        </div>
      )}

      {canAdd && (
        <Button
          type="button"
          size="sm"
          variant="dashed"
          block
          onClick={() => {
            setSaved(null);
            setView("add");
          }}
        >
          <Plus size={13} aria-hidden="true" />
          Add connection
        </Button>
      )}
    </section>
  );
}
