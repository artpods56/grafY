"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowUpRight,
  Check,
  LoaderCircle,
  Plus,
  RefreshCw,
} from "lucide-react";

import { Button, ButtonLink, IconButton } from "@/components/ui/button";
import { CredentialCallout } from "@/features/credentials/CredentialBadge";
import type { CredentialActionOutcome } from "@/features/credentials/credential-action-state";
import {
  credentialFieldLabel,
  credentialStatusDescription,
  credentialStatusLabel,
  credentialStatusTone,
  type CredentialTone,
} from "@/features/credentials/credential-display";
import { providerSummary } from "@/features/credentials/provider-presets";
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
  connectionRows,
  troubledVerification,
  type ConnectionRow,
} from "./vault-connections";
import { VaultKeyDraft } from "./VaultKeyDraft";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

/** A status word replacing the last one: out of a soft blur, never a jump. */
const arrive = stylex.keyframes({
  from: { opacity: 0, filter: "blur(4px)" },
  to: { opacity: 1, filter: "blur(0px)" },
});

/** A mark appearing in its slot, the same blur the swap uses. */
const bloom = stylex.keyframes({
  from: { opacity: 0, filter: "blur(4px)", transform: "scale(0.6)" },
  to: { opacity: 1, filter: "blur(0px)", transform: "scale(1)" },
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
  list: { minWidth: 0, display: "grid", gap: "4px" },
  /** A quiet caption between the Workspace's keys and the server's own. */
  groupLabel: {
    margin: 0,
    paddingBlock: "10px 2px",
    paddingInline: "10px",
    color: tokens.colorSubtle,
    fontSize: "10.5px",
    fontWeight: 500,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
  },
  /**
   * One key: the pickable button, then whatever acts on the row from the
   * right. The aside only exists when it holds something, so a plain row's
   * text runs to its edge.
   */
  rowWrap: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: tokens.radiusMd,
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  rowWrapPickable: {
    backgroundColor: { default: "transparent", ":hover": tokens.colorHover },
  },
  /** The chosen key: a tinted surface and a crisp edge. */
  rowWrapActive: {
    backgroundColor: tokens.colorAccentSoft,
    borderColor: tokens.colorAccentBorder,
  },
  rowWrapDisabled: { opacity: 0.55 },
  row: {
    height: "auto",
    minWidth: 0,
    width: "100%",
    display: "grid",
    gridTemplateColumns: "28px minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: "12px",
    paddingBlock: "8px",
    paddingInline: "10px",
    borderRadius: tokens.radiusMd,
    // The row's surface belongs to its wrapper, which also holds the aside.
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": "transparent",
    },
    color: tokens.colorText,
    textAlign: "start",
    lineHeight: 1.3,
    whiteSpace: "normal",
  },
  /** Name over provider: one scan line down the list. */
  rowText: { minWidth: 0, display: "grid", gap: "3px" },
  /** Truncates well before the status: a long name never crowds the right. */
  rowLabel: {
    minWidth: 0,
    maxWidth: "220px",
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 550,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  /** Provider, typed endpoint and key tail, laid out apart rather than joined. */
  rowMeta: {
    minWidth: 0,
    display: "flex",
    alignItems: "baseline",
    gap: "10px",
    overflow: "hidden",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 400,
    whiteSpace: "nowrap",
  },
  metaPart: { flexShrink: 0 },
  metaHost: {
    minWidth: 0,
    maxWidth: "150px",
    flexShrink: 1,
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  mono: { fontFamily: MONO_FONT, letterSpacing: "0.02em" },
  /**
   * A key's status, in words, only when it is worth saying. The same slot
   * says "Verifying…" during a check and then what the check found.
   */
  health: {
    flexShrink: 0,
    fontSize: tokens.fontSizeXs,
    fontWeight: 550,
    whiteSpace: "nowrap",
    animationName: arrive,
    animationDuration: {
      default: "220ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
  },
  healthSuccess: { color: tokens.colorSuccess },
  healthDanger: { color: tokens.colorDanger },
  healthWarning: { color: tokens.colorWarning },
  healthQuiet: { color: tokens.colorSubtle, fontWeight: 400 },
  aside: {
    display: "flex",
    alignItems: "center",
    gap: "2px",
    paddingInlineEnd: "8px",
  },
  /** The row's one right-hand cell: a check, a re-verify, or a spinner. */
  slotCell: {
    display: "grid",
    placeItems: "center",
    width: "28px",
    height: "28px",
    color: tokens.colorTextEmphasis,
  },
  /** The mark keeps its ink while the pick or check it shows is running. */
  slotKeepInk: {
    color: {
      default: tokens.colorTextEmphasis,
      ":disabled": tokens.colorTextEmphasis,
    },
  },
  /** A mark appearing where there was none. */
  mark: {
    animationName: bloom,
    animationDuration: {
      default: "200ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
  },
  /**
   * Two icons in one cell, cross-fading through a blur: a re-verify arrow
   * that becomes a spinner, a spinner that settles into a check.
   */
  swap: { display: "grid", placeItems: "center" },
  swapLayer: {
    gridRow: "1",
    gridColumn: "1",
    display: "grid",
    placeItems: "center",
    transitionProperty: "opacity, filter, transform",
    transitionDuration: {
      default: "200ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
  },
  swapShown: { opacity: 1, filter: "blur(0px)", transform: "scale(1)" },
  swapHidden: { opacity: 0, filter: "blur(4px)", transform: "scale(0.6)" },
  /** Quiet inline ghost row at the bottom of the list: expands into the draft. */
  addRow: {
    height: "auto",
    minWidth: 0,
    width: "100%",
    display: "grid",
    gridTemplateColumns: "28px minmax(0, 1fr)",
    alignItems: "center",
    columnGap: "12px",
    paddingBlock: "9px",
    paddingInlineStart: "11px",
    paddingInlineEnd: "10px",
    borderRadius: tokens.radiusMd,
    color: {
      default: tokens.colorSubtle,
      ":hover:not(:disabled)": tokens.colorText,
    },
    fontSize: tokens.fontSizeMd,
    fontWeight: 500,
    textAlign: "start",
    lineHeight: 1.3,
  },
  addIcon: {
    display: "inline-grid",
    placeItems: "center",
    width: "28px",
    height: "24px",
  },
  emptyDraft: {
    display: "grid",
    gap: "8px",
  },
  /** Under a solid hairline, apart from the keys. */
  footer: {
    paddingTop: "10px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: "8px",
  },
  footerLink: { color: tokens.colorMuted },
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

type Operation =
  | { kind: "verify"; row: ConnectionRow }
  | { kind: "select"; selection: NodeCredentialSelection }
  | { kind: "adopt"; credential: Credential };

function Spinner({ size }: { size: number }) {
  return (
    <LoaderCircle
      size={size}
      aria-hidden="true"
      {...stylex.props(styles.spinner)}
    />
  );
}

type SlotGlyph = "check" | "refresh" | "spinner" | null;

/**
 * The row's one right-hand mark, three glyphs in one cell that cross-fade
 * through a blur: the chosen row's check, the re-verify arrow it turns into
 * under the pointer, and the spinner while a pick saves or a check runs.
 */
function SlotIcon({ shown }: { shown: SlotGlyph }) {
  const layer = (glyph: Exclude<SlotGlyph, null>) =>
    stylex.props(
      styles.swapLayer,
      shown === glyph ? styles.swapShown : styles.swapHidden,
    );
  return (
    <span
      aria-hidden="true"
      data-slot-glyph={shown ?? "none"}
      {...stylex.props(styles.swap)}
    >
      <span {...layer("check")}>
        <Check size={16} strokeWidth={2.25} />
      </span>
      <span {...layer("refresh")}>
        <RefreshCw size={14} />
      </span>
      <span {...layer("spinner")}>
        <Spinner size={15} />
      </span>
    </span>
  );
}

/** What a row's status slot says, in which tone, and the whole story behind it. */
interface RowStatus {
  label: string;
  tone: CredentialTone | "quiet";
  detail: string;
  /** Keys the word: a new word blurs in over the old one. */
  key: string;
}

const STATUS_TONE = {
  success: styles.healthSuccess,
  warning: styles.healthWarning,
  danger: styles.healthDanger,
  neutral: styles.healthQuiet,
  quiet: styles.healthQuiet,
} as const satisfies Record<RowStatus["tone"], unknown>;

/** A key's standing health: words for a key that is not plainly fine. */
function healthStatus(
  verification: CredentialVerificationStatus | null,
): RowStatus | null {
  if (verification === null) return null;
  const troubled = troubledVerification(verification);
  if (!troubled && verification !== "unverified") return null;
  return {
    label: credentialStatusLabel[verification],
    tone: troubled ? credentialStatusTone(verification) : "quiet",
    detail: credentialStatusDescription[verification],
    key: `health:${verification}`,
  };
}

function StatusWord({ status }: { status: RowStatus | null }) {
  // Always present, so a screen reader hears each new word on this row.
  return (
    <span aria-live="polite" aria-atomic="true">
      {status && (
        <span
          key={status.key}
          data-connection-status={status.key}
          title={status.detail}
          {...stylex.props(styles.health, STATUS_TONE[status.tone])}
        >
          {status.label}
        </span>
      )}
    </span>
  );
}

/**
 * One vault-backed key of a node: the Workspace's keys, and the server's own
 * when the deployment has one. The node has one binding for everyone, so the
 * chosen row is the answer for every person who opens the picker. A troubled
 * key says so in words and can be checked again in place; "New key" opens a
 * draft row at the end of the Workspace's keys, and the list stays put.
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
  /** A new key is being typed into the list's last row. */
  const [drafting, setDrafting] = React.useState(false);
  /** Where focus goes back to when the draft row is put away. */
  const newKeyRef = React.useRef<HTMLButtonElement>(null);
  const draftWasOpen = React.useRef(false);
  React.useEffect(() => {
    if (draftWasOpen.current && !drafting) newKeyRef.current?.focus();
    draftWasOpen.current = drafting;
  }, [drafting]);
  /** The row under the pointer, and whether the pointer is on its mark. */
  const [hot, setHot] = React.useState<{ row: string; slot: boolean } | null>(
    null,
  );
  const [state, dispatch] = useCredentialAction(
    async (operation: Operation): Promise<CredentialActionOutcome | void> => {
      if (!vault) return;
      if (operation.kind === "select") {
        await vault.select(operation.selection);
        return;
      }
      if (operation.kind === "adopt") {
        const { credential } = operation;
        const outcome = {
          label: credentialStatusLabel[credential.verification_status],
          tone: credentialStatusTone(credential.verification_status),
        };
        const found =
          credential.verification_message ??
          credentialStatusDescription[credential.verification_status];
        if (!vault.canEditShared) {
          await vault.refresh();
          return { ...outcome, message: `Saved. ${found}` };
        }
        await vault.select({
          mode: "credential",
          credential_id: credential.id,
        });
        await vault.refresh();
        return { ...outcome, message: `Saved and now in use. ${found}` };
      }
      const { row } = operation;
      if (row.credentialId && vault.canManageShared) {
        const result = await reverifyCredential(
          vault.workspaceId,
          row.credentialId,
        );
        await vault.refresh();
        return {
          label: credentialStatusLabel[result.verification_status],
          message:
            result.verification_message ??
            credentialStatusDescription[result.verification_status],
          tone: credentialStatusTone(result.verification_status),
        };
      }
      const result = await vault.verify();
      await vault.refresh();
      return {
        label: credentialStatusLabel[result.status],
        message: result.message,
        tone: credentialStatusTone(result.status),
      };
    },
  );
  if (!vault) return null;
  const { status, credentials } = vault;
  const busy = state.kind === "pending";
  const pendingId = state.kind === "pending" ? state.id : null;
  const canPick = vault.canEditShared;
  const unavailable = !input.ready || busy || !canPick;
  const rows = connectionRows({ status, credentials });
  const workspaceRows = rows.filter((row) => row.group === "workspace");
  const serverRows = rows.filter((row) => row.group === "server");
  const canAdd = input.ready && vault.canManageShared;
  // A failure whose row is not on the list (a new key the list has not
  // loaded yet) still has to be said: above the list.
  const orphanFailure =
    state.kind === "failed" &&
    !rows.some((row) => state.id === row.id || state.id === `verify:${row.id}`)
      ? state
      : null;
  const boundFields = Object.entries(vault.provider.defaults ?? {}).filter(
    ([, value]) => value.trim().length > 0,
  );

  function canReverify(row: ConnectionRow): boolean {
    // Any key the provider can check, healthy ones too: the check costs no
    // room, it waits under the row's mark until the pointer asks for it.
    if (!input.ready || row.verification === null) return false;
    if (row.verification === "unsupported") return false;
    if (row.credentialId && vault?.canManageShared) return true;
    return Boolean(
      row.active &&
      vault?.canVerify &&
      status.configured &&
      status.supports_verification,
    );
  }

  function pick(row: ConnectionRow) {
    if (row.active || row.disabled || unavailable) return;
    setDrafting(false);
    dispatch({
      kind: "start",
      id: row.id,
      operation: { kind: "select", selection: row.selection },
    });
  }

  function openAdd() {
    setDrafting(true);
  }

  /**
   * What the row's status slot says: "Verifying…" while it is checked, then
   * what its last pick, check or save came to, else its standing health.
   */
  function statusOf(row: ConnectionRow): RowStatus | null {
    const mine = (id: string) => id === row.id || id === `verify:${row.id}`;
    if (state.kind === "pending" && state.id === `verify:${row.id}`) {
      return {
        label: "Verifying…",
        tone: "quiet",
        detail: "Checking this key with the provider.",
        key: "verifying",
      };
    }
    if (state.kind === "failed" && mine(state.id)) {
      return {
        label: state.label,
        tone: "danger",
        detail: state.message,
        key: `failed:${state.label}`,
      };
    }
    if (state.kind === "complete" && mine(state.id)) {
      // A key that is fine says nothing: no word is the good answer.
      if (state.outcome.tone === "success") return null;
      return {
        label: state.outcome.label,
        tone: state.outcome.tone,
        detail: state.outcome.message,
        key: `done:${state.outcome.label}`,
      };
    }
    return healthStatus(row.verification);
  }

  const draftOpen = canAdd && (workspaceRows.length === 0 || drafting);
  const draft = draftOpen ? (
    <VaultKeyDraft
      workspaceId={vault.workspaceId}
      provider={{
        ...vault.provider,
        supportsVerification: status.supports_verification,
      }}
      create={vault.create}
      autoFocus={workspaceRows.length > 0 || !heading}
      onCancel={workspaceRows.length > 0 ? () => setDrafting(false) : undefined}
      onSaved={(credential) => {
        setDrafting(false);
        // The answer lands on the new key's own row.
        dispatch({
          kind: "start",
          id: `credential:${credential.id}`,
          operation: { kind: "adopt", credential },
        });
      }}
    />
  ) : null;

  function renderRow(row: ConnectionRow) {
    const selecting = pendingId === row.id;
    const verifying = pendingId === `verify:${row.id}`;
    const reverify = canReverify(row);
    const pickable = !row.active && !row.disabled && !unavailable;
    const rowHot = hot?.row === row.id;
    const slotHot = rowHot && hot?.slot === true;
    // The chosen row keeps its check until the pointer is on the check
    // itself; another row has nothing there, so hovering it shows the arrow.
    const shown: SlotGlyph =
      selecting || verifying
        ? "spinner"
        : reverify && !busy && (slotHot || (rowHot && !row.active))
          ? "refresh"
          : row.active
            ? "check"
            : null;
    const hasSlot = reverify || row.active || selecting;
    return (
      <div
        key={row.id}
        data-connection-row={row.id}
        data-active={row.active || undefined}
        onPointerEnter={() => setHot({ row: row.id, slot: false })}
        onPointerLeave={() => setHot(null)}
        {...stylex.props(
          styles.rowWrap,
          pickable && styles.rowWrapPickable,
          row.active && styles.rowWrapActive,
          row.disabled && styles.rowWrapDisabled,
        )}
      >
        <Button
          type="button"
          variant="ghost"
          role="radio"
          aria-checked={row.active}
          aria-busy={selecting || undefined}
          data-connection={row.id}
          title={row.reason ?? row.tooltip ?? undefined}
          disabled={!input.ready || !canPick || row.disabled || busy}
          xstyle={styles.row}
          onClick={() => pick(row)}
        >
          <ProviderIcon name={row.icon} size="md" />
          <span {...stylex.props(styles.rowText)}>
            <span title={row.label} {...stylex.props(styles.rowLabel)}>
              {row.label}
            </span>
            <span {...stylex.props(styles.rowMeta)}>
              <span {...stylex.props(styles.metaPart)}>{row.provider}</span>
              {row.host && (
                <span
                  title={row.host}
                  {...stylex.props(styles.metaHost, styles.mono)}
                >
                  {row.host}
                </span>
              )}
              {row.keyHint && (
                <span
                  data-connection-key-hint="true"
                  {...stylex.props(styles.metaPart, styles.mono)}
                >
                  {row.keyHint}
                </span>
              )}
            </span>
          </span>
          <StatusWord status={statusOf(row)} />
        </Button>
        {hasSlot && (
          <span {...stylex.props(styles.aside)}>
            {reverify ? (
              <IconButton
                label={`Re-verify ${row.label}`}
                title="Check this key with the provider again"
                size="sm"
                variant="ghost"
                disabled={busy}
                data-connection-mark={
                  selecting || verifying
                    ? "busy"
                    : row.active
                      ? "chosen"
                      : "idle"
                }
                xstyle={[
                  styles.slotCell,
                  (selecting || verifying || row.active) && styles.slotKeepInk,
                ]}
                onPointerEnter={() => setHot({ row: row.id, slot: true })}
                onPointerLeave={() => setHot({ row: row.id, slot: false })}
                onFocus={(event) => {
                  if (event.currentTarget.matches(":focus-visible")) {
                    setHot({ row: row.id, slot: true });
                  }
                }}
                onBlur={() => setHot(null)}
                onClick={() =>
                  dispatch({
                    kind: "start",
                    id: `verify:${row.id}`,
                    operation: { kind: "verify", row },
                  })
                }
              >
                <SlotIcon shown={shown} />
              </IconButton>
            ) : (
              <span
                aria-hidden="true"
                data-connection-mark={selecting ? "busy" : "chosen"}
                {...stylex.props(styles.slotCell, styles.mark)}
              >
                <SlotIcon shown={shown} />
              </span>
            )}
          </span>
        )}
      </div>
    );
  }

  return (
    <section
      aria-label={input.title}
      data-vault-credential={input.name}
      data-vault-view={draft ? "draft" : "pick"}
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

      {!input.ready && (
        <p {...stylex.props(styles.helper)}>
          Save the node settings to change its key.
        </p>
      )}
      {status.shared_credential_missing && (
        <CredentialCallout tone="danger" title="This node's key was removed">
          The key it ran with is no longer in this workspace. Pick another one
          below.
        </CredentialCallout>
      )}
      {orphanFailure && (
        <CredentialCallout tone="danger" title={orphanFailure.label}>
          {orphanFailure.message}
        </CredentialCallout>
      )}

      {workspaceRows.length === 0 &&
        (canAdd ? (
          <div
            data-connection-empty="owner"
            {...stylex.props(styles.emptyDraft)}
          >
            <p {...stylex.props(styles.helper)}>
              {providerSummary(vault.provider.kind)}
            </p>
            {draft}
          </div>
        ) : (
          <p data-connection-empty="member" {...stylex.props(styles.helper)}>
            No keys in this workspace yet. Ask a workspace owner to add one.
          </p>
        ))}

      {rows.length > 0 && (
        <div
          role="radiogroup"
          aria-label={`Choose ${input.title}`}
          aria-disabled={unavailable || undefined}
          {...stylex.props(styles.list)}
        >
          {workspaceRows.map(renderRow)}
          {workspaceRows.length > 0 &&
            canAdd &&
            (draft ?? (
              <Button
                ref={newKeyRef}
                type="button"
                variant="ghost"
                data-vault-add-row="true"
                disabled={busy}
                xstyle={styles.addRow}
                onClick={openAdd}
              >
                <span aria-hidden="true" {...stylex.props(styles.addIcon)}>
                  <Plus size={16} />
                </span>
                <span>Add a key…</span>
              </Button>
            ))}
          {serverRows.length > 0 && (
            <>
              <p
                data-connection-group="server"
                {...stylex.props(styles.groupLabel)}
              >
                Built in
              </p>
              {serverRows.map(renderRow)}
            </>
          )}
        </div>
      )}

      {vault.settingsHref && (
        <div {...stylex.props(styles.footer)}>
          <ButtonLink
            href={vault.settingsHref}
            target="_blank"
            rel="noopener noreferrer"
            size="sm"
            variant="ghost"
            xstyle={styles.footerLink}
          >
            Manage in Settings
            <ArrowUpRight size={13} aria-hidden="true" />
          </ButtonLink>
        </div>
      )}
    </section>
  );
}
