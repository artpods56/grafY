"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowLeft,
  CircleDashed,
  LoaderCircle,
  Plus,
  RefreshCw,
  User,
} from "lucide-react";

import { Button, ButtonLink, IconButton } from "@/components/ui/button";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  CredentialCallout,
  VerificationDot,
} from "@/features/credentials/CredentialBadge";
import { CredentialForm } from "@/features/credentials/CredentialForm";
import {
  credentialFieldLabel,
  credentialStatusLabel,
  credentialStatusTone,
} from "@/features/credentials/credential-display";
import { ProviderIcon } from "@/features/credentials/ProviderIcon";
import { useCredentialAction } from "@/features/credentials/useCredentialAction";
import {
  reverifyCredential,
  type Credential,
  type CredentialVerificationStatus,
} from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";
import type { NodeCredentialSelection } from "../../authoring/node-secrets";
import type { CellSecretInputSpec } from "../cell-contracts";
import {
  CONNECTION_GROUP_LABEL,
  connectionRows,
  type ConnectionIcon,
  type ConnectionRow,
  type ConnectionScope,
} from "./vault-connections";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, monospace";

const styles = stylex.create({
  slot: { display: "grid", gap: "12px", minWidth: 0 },
  /** Only a node with several keys names each one. */
  heading: {
    margin: 0,
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  /** The settings the stored key is bound to, read-only: name beside value. */
  bindings: {
    margin: 0,
    display: "grid",
    gridTemplateColumns: "max-content minmax(0, 1fr)",
    columnGap: "12px",
    rowGap: "2px",
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
  },
  bindingName: { color: tokens.colorSubtle },
  bindingValue: {
    margin: 0,
    minWidth: 0,
    overflowWrap: "anywhere",
    color: tokens.colorText,
    fontFamily: MONO_FONT,
  },
  helper: {
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
  },
  /** Every key the node could run with: plain rows on the dialog's surface. */
  list: { minWidth: 0, display: "grid", gap: "2px" },
  groupLabel: {
    margin: 0,
    paddingBlock: "12px 4px",
    paddingInline: "10px",
    color: tokens.colorSubtle,
    fontSize: "10.5px",
    fontWeight: 500,
    letterSpacing: "0.05em",
    textTransform: "uppercase",
  },
  // Every row keeps the re-verify column, so status dots line up whether
  // the chosen row draws its button there or not.
  rowWrap: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) 28px",
    paddingInlineEnd: "4px",
    alignItems: "center",
    borderRadius: tokens.radiusMd,
  },
  /** The chosen key: a soft fill, nothing raised. */
  rowWrapActive: {
    backgroundColor: tokens.colorSurfaceRaised,
  },
  row: {
    height: "auto",
    minWidth: 0,
    width: "100%",
    display: "grid",
    gridTemplateColumns: "28px minmax(0, 1fr) auto 8px",
    alignItems: "center",
    columnGap: "12px",
    paddingBlock: "7px",
    paddingInline: "10px",
    borderRadius: tokens.radiusMd,
    color: tokens.colorText,
    fontSize: tokens.fontSizeMd,
    fontWeight: 500,
    textAlign: "start",
    lineHeight: 1.3,
  },
  rowActive: {
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": "transparent",
    },
  },
  rowName: {
    minWidth: 0,
    display: "flex",
    alignItems: "baseline",
    gap: "8px",
  },
  /** Said after the name, quieter than it: not a pill. */
  rowNote: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 400,
  },
  rowLabel: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  /** What tells two rows apart: a key's tail, or the key a default runs. */
  mono: { fontFamily: MONO_FONT, letterSpacing: "0.04em" },
  rowAside: {
    minWidth: 0,
    maxWidth: "160px",
    overflow: "hidden",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 400,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  /** A mark that is not a provider: a quiet glyph in a provider's space. */
  plainIcon: {
    display: "inline-grid",
    placeItems: "center",
    width: "28px",
    height: "28px",
    color: tokens.colorMuted,
  },
  /** Under a dashed rule, apart from the keys. */
  footer: {
    paddingTop: "10px",
    borderTopWidth: "1px",
    borderTopStyle: "dashed",
    borderTopColor: tokens.colorBorder,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
  },
  quiet: { color: tokens.colorMuted },
  addHeader: { display: "flex", alignItems: "center", gap: "8px" },
  addTitle: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
  },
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

const SCOPE_TABS = [
  { value: "personal", label: "For me" },
  { value: "shared", label: "For everyone" },
] as const;

type Operation =
  | { kind: "verify" }
  | { kind: "select"; selection: NodeCredentialSelection }
  | { kind: "adopt"; credential: Credential };

function RowIcon({ icon }: { icon: ConnectionIcon }) {
  if (icon === "user" || icon === "none") {
    const Icon = icon === "user" ? User : CircleDashed;
    return (
      <span aria-hidden="true" {...stylex.props(styles.plainIcon)}>
        <Icon size={20} strokeWidth={1.6} />
      </span>
    );
  }
  return <ProviderIcon name={icon} size="md" />;
}

/**
 * One vault-backed key of a node, as one list of the keys it could run with:
 * the Workspace's, the person's own, and the server's. The chosen row is the
 * answer and carries the key's verification. Someone who may set the graph's
 * default switches between "For me" and "For everyone"; "New key" swaps the
 * list for the two-step add flow.
 */
export function CellVaultCredential({
  input,
  heading = false,
}: {
  input: CellSecretInputSpec;
  /** Name this key: the dialog holds more than one. */
  heading?: boolean;
}) {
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
        // A new Workspace key becomes the graph's default when this person
        // may set it, and their own override steps aside so the card runs it.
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
  const canPickScope = vault.canEditShared && vault.canSelectPersonal;
  const activeScope: ConnectionScope = !vault.canEditShared
    ? "personal"
    : !vault.canSelectPersonal
      ? "shared"
      : scope;
  const canPick = vault.canSelectPersonal || vault.canEditShared;
  const rows = connectionRows({ scope: activeScope, status, credentials });
  const canReverify =
    input.ready &&
    activeScope === "personal" &&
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

  /** The chosen row always says how its key stands; others only if badly. */
  function showDot(
    row: ConnectionRow,
    verification: CredentialVerificationStatus,
  ) {
    return row.active || credentialStatusTone(verification) !== "success";
  }

  /** The chosen row's status: what runs for me, or the default's own key. */
  function activeVerification(row: ConnectionRow) {
    if (activeScope === "shared") return row.verification;
    return status.effective_verification_status ?? row.verification;
  }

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
          <span {...stylex.props(styles.addTitle)}>New key</span>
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
      data-credential-source={status.effective_source}
      {...stylex.props(styles.slot)}
    >
      {heading && <h3 {...stylex.props(styles.heading)}>{input.title}</h3>}
      {boundFields.length > 0 && (
        <dl data-credential-bindings="true" {...stylex.props(styles.bindings)}>
          {boundFields.map(([field, value]) => (
            <React.Fragment key={field}>
              <dt {...stylex.props(styles.bindingName)}>
                {credentialFieldLabel(field)}
              </dt>
              <dd {...stylex.props(styles.bindingValue)}>{value}</dd>
            </React.Fragment>
          ))}
        </dl>
      )}

      {canPickScope && (
        <SegmentedControl
          size="sm"
          aria-label={`Who ${input.title} is chosen for`}
          value={activeScope}
          options={SCOPE_TABS}
          onValueChange={setScope}
        />
      )}

      {input.ready && canPick && !rows.some((row) => row.active) && (
        <p {...stylex.props(styles.helper)}>
          {status.effective_source === "inline_legacy"
            ? "Runs with a key saved on this node. Pick one below to replace it."
            : activeScope === "shared"
              ? "No key for everyone yet. Pick one below."
              : "No key picked yet. Pick one below to run this node."}
        </p>
      )}
      {!input.ready && (
        <p {...stylex.props(styles.helper)}>
          Save the node settings to change its key.
        </p>
      )}
      {status.shared_credential_missing && (
        <CredentialCallout tone="danger" title="Everyone's default key is gone">
          The key this node ran with for everyone was removed or is no longer
          shared.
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
        <div
          role="radiogroup"
          aria-label={`Choose ${input.title}`}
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
              {rows.map((row) => {
                const verification = row.active
                  ? activeVerification(row)
                  : row.verification;
                return (
                  <div
                    key={row.id}
                    {...stylex.props(
                      styles.rowWrap,
                      row.active && styles.rowWrapActive,
                    )}
                  >
                    <Button
                      type="button"
                      variant="ghost"
                      role="radio"
                      aria-checked={row.active}
                      data-connection={row.id}
                      title={row.reason ?? row.tooltip ?? undefined}
                      disabled={unavailable || row.disabled}
                      xstyle={[styles.row, row.active && styles.rowActive]}
                      onClick={() => pick(row)}
                    >
                      <RowIcon icon={row.icon} />
                      <span {...stylex.props(styles.rowName)}>
                        <span {...stylex.props(styles.rowLabel)}>
                          {row.label}
                        </span>
                        {row.note && (
                          <span {...stylex.props(styles.rowNote)}>
                            {row.note}
                          </span>
                        )}
                        {row.everyonesDefault && (
                          <span
                            data-everyones-default="true"
                            {...stylex.props(styles.rowNote)}
                          >
                            everyone&apos;s default
                          </span>
                        )}
                      </span>
                      {row.keyHint ? (
                        <span {...stylex.props(styles.rowAside, styles.mono)}>
                          {row.keyHint}
                        </span>
                      ) : (
                        <span />
                      )}
                      {verification && showDot(row, verification) ? (
                        <VerificationDot status={verification} />
                      ) : (
                        <span />
                      )}
                    </Button>
                    {row.active && canReverify && (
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
                );
              })}
            </React.Fragment>
          ))}
        </div>
      )}

      {(canAdd || vault.settingsHref) && (
        <div {...stylex.props(styles.footer)}>
          {canAdd ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              xstyle={styles.quiet}
              onClick={() => {
                setSaved(null);
                setView("add");
              }}
            >
              <Plus size={13} aria-hidden="true" />
              New key
            </Button>
          ) : (
            <span />
          )}
          {vault.settingsHref && (
            <ButtonLink
              href={vault.settingsHref}
              size="sm"
              variant="ghost"
              xstyle={styles.quiet}
            >
              Manage in Settings
            </ButtonLink>
          )}
        </div>
      )}
    </section>
  );
}
