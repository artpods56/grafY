"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { KeyRound, Pencil, RefreshCw, Trash2, Vault } from "lucide-react";
import useSWR from "swr";

import { Button, IconButton } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import {
  CredentialBadge,
  CredentialCallout,
  VerificationBadge,
} from "@/features/credentials/CredentialBadge";
import {
  CredentialForm,
  type CredentialProvider,
} from "@/features/credentials/CredentialForm";
import {
  CredentialFieldOptions,
  readFieldOptionFilters,
} from "@/features/credentials/CredentialFieldOptions";
import {
  credentialHost,
  inferPreset,
} from "@/features/credentials/provider-presets";
import { ProviderIcon } from "@/features/credentials/ProviderIcon";
import {
  credentialStatusLabel,
  credentialStatusTone,
  providerDisplayName,
} from "@/features/credentials/credential-display";
import {
  credentialListReducer,
  type CredentialListState,
} from "@/features/credentials/credential-list-state";
import { useNodeRegistry } from "@/hooks/use-api";
import {
  deleteCredential,
  listCredentials,
  reverifyCredential,
  updateCredential,
  type Credential,
} from "@/lib/api";
import { credentialVerificationFailure } from "@/lib/api/credentials";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { PendingLabel, DelayedSpinner } from "@/components/ui/pending";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { workspaceSettingsStyles as settings } from "./workspace-settings.styles";

const MONO = "var(--font-geist-mono), ui-monospace, SFMono-Regular, monospace";

const styles = stylex.create({
  list: { display: "grid", gap: "12px" },
  rows: {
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
  rowMain: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    flexWrap: "wrap",
    gap: "10px 16px",
  },
  description: {
    minWidth: 0,
    flexGrow: 1,
    flexBasis: "240px",
    display: "grid",
    gap: "5px",
  },
  identity: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px 8px",
  },
  label: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 550,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  hint: {
    color: tokens.colorSubtle,
    fontFamily: MONO,
    fontSize: tokens.fontSizeXs,
    letterSpacing: "0.02em",
  },
  status: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "4px 8px",
  },
  meta: {
    minWidth: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
    overflowWrap: "anywhere",
  },
  actions: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    gap: "4px",
  },
  confirm: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px",
    color: tokens.colorDanger,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
  },
  edit: {
    display: "grid",
    gap: "10px",
    padding: "12px",
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorBg,
    boxShadow: `inset 0 0 0 1px ${tokens.colorBorder}`,
  },
  editFields: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@media (min-width: 720px)": "repeat(2, minmax(0, 1fr))",
    },
    gap: "10px 12px",
  },
  editActions: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px",
  },
  empty: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    margin: 0,
    padding: "14px 16px",
    borderWidth: "1px",
    borderStyle: "dashed",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.5,
  },
  muted: { margin: 0, color: tokens.colorSubtle, fontSize: tokens.fontSizeSm },
});

function EditCredentialForm({
  workspaceId,
  row,
  state,
  dispatch,
}: {
  workspaceId: string;
  row: Credential;
  state: CredentialListState;
  dispatch: (action: Parameters<typeof credentialListReducer>[1]) => void;
}) {
  const saving = state.kind === "busy" && state.operation === "update";
  const failure = state.kind === "editing" ? state.failure : undefined;
  return (
    <form
      aria-label={`Edit ${row.label}`}
      {...stylex.props(styles.edit)}
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) return;
        const data = new FormData(event.currentTarget);
        const label = String(data.get("label") ?? "").trim();
        const value = String(data.get("value") ?? "");
        const renamed = label && label !== row.label ? label : null;
        const fieldOptionFilters = readFieldOptionFilters(
          data,
          row.curatable_fields ?? [],
          row.field_option_filters,
        );
        if (!renamed && !value && !fieldOptionFilters) {
          dispatch({ kind: "cancel" });
          return;
        }
        const save_if_unverified =
          event.nativeEvent instanceof SubmitEvent &&
          event.nativeEvent.submitter?.getAttribute("value") === "save-anyway";
        dispatch({
          kind: "submit-edit",
          id: row.id,
          body: {
            label: renamed,
            value: value || null,
            verify: true,
            save_if_unverified,
            ...(fieldOptionFilters && {
              field_option_filters: fieldOptionFilters,
            }),
          },
        });
      }}
    >
      <div {...stylex.props(styles.editFields)}>
        <Field label="Label">
          <TextInput
            autoFocus
            name="label"
            defaultValue={row.label}
            maxLength={160}
            disabled={saving}
            required
          />
        </Field>
        <Field
          label="Replacement key"
          description="Leave empty to keep the current key."
        >
          <TextInput
            name="value"
            type="password"
            mono
            placeholder="Paste a new key to rotate"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            disabled={saving}
          />
        </Field>
      </div>
      {row.curatable_fields?.map((fieldName) => (
        <CredentialFieldOptions
          key={fieldName}
          fieldName={fieldName}
          initialOptions={row.field_option_filters?.[fieldName]}
          saved={{ workspaceId, credentialId: row.id, usable: row.usable }}
          disabled={saving}
        />
      ))}
      {failure && (
        <CredentialCallout
          tone={failure.canSave ? "warning" : "danger"}
          title={failure.canSave ? "Not verified" : "Not saved"}
        >
          {failure.message}
        </CredentialCallout>
      )}
      <div {...stylex.props(styles.editActions)}>
        <Button
          type="submit"
          size="xs"
          variant="primary"
          disabled={saving}
          aria-busy={saving}
        >
          <PendingLabel pending={saving} label="Save changes" busy="Saving…" />
        </Button>
        {failure?.canSave && (
          <Button
            type="submit"
            value="save-anyway"
            size="xs"
            variant="secondary"
            disabled={saving}
          >
            Save anyway
          </Button>
        )}
        <Button
          type="button"
          size="xs"
          variant="ghost"
          disabled={saving}
          onClick={() => dispatch({ kind: "cancel" })}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

function CredentialRow({
  workspaceId,
  row,
  canManage,
  state,
  dispatch,
}: {
  workspaceId: string;
  row: Credential;
  canManage: boolean;
  state: CredentialListState;
  dispatch: (action: Parameters<typeof credentialListReducer>[1]) => void;
}) {
  const busy = state.kind === "busy";
  const mine = "id" in state && state.id === row.id;
  const verifying = busy && mine && state.operation === "verify";
  const deleting = busy && mine && state.operation === "delete";
  const confirming = state.kind === "confirming-delete" && mine;
  const editing =
    mine &&
    (state.kind === "editing" || (busy && state.operation === "update"));
  const editRef = React.useRef<HTMLButtonElement>(null);
  const deleteRef = React.useRef<HTMLButtonElement>(null);
  const action = editing ? "edit" : confirming || deleting ? "delete" : null;
  const previous = React.useRef(action);
  React.useLayoutEffect(() => {
    const from = previous.current;
    previous.current = action;
    if (action || !from || busy) return;
    if (document.activeElement !== document.body) return;
    (from === "edit" ? editRef : deleteRef).current?.focus();
  }, [action, busy]);
  const blockedReason = !row.usable
    ? "This key is unavailable"
    : !row.supports_verification
      ? "This provider cannot check keys"
      : null;
  const reasonId = React.useId();
  const notice =
    state.kind === "idle" && state.notice?.id === row.id
      ? state.notice
      : undefined;
  const detail = [row.verification_hint, row.verification_message]
    .filter(Boolean)
    .join(" · ");
  const preset = inferPreset(row.provider_kind, row.base_url);
  const host = credentialHost(row.base_url);

  return (
    <li
      tabIndex={-1}
      data-credential-row={row.id}
      {...stylex.props(styles.row)}
    >
      <div {...stylex.props(styles.rowMain)}>
        <div {...stylex.props(styles.description)}>
          <div {...stylex.props(styles.identity)}>
            <ProviderIcon name={preset.icon} framed />
            <CredentialBadge
              tone="outline"
              title={providerDisplayName(row.provider_kind)}
            >
              {preset.id === "custom"
                ? providerDisplayName(row.provider_kind)
                : preset.name}
            </CredentialBadge>
            <strong title={row.label} {...stylex.props(styles.label)}>
              {row.label}
            </strong>
            {host && <span {...stylex.props(styles.meta)}>{host}</span>}
            {row.key_hint && (
              <code {...stylex.props(styles.hint)}>{row.key_hint}</code>
            )}
          </div>
          <div {...stylex.props(styles.status)}>
            {row.usable ? (
              <VerificationBadge status={row.verification_status} />
            ) : (
              <CredentialBadge
                tone="danger"
                title="This key cannot be decrypted with the server's current keys."
              >
                Unavailable
              </CredentialBadge>
            )}
            {canManage && blockedReason && (
              <span id={reasonId} {...stylex.props(styles.meta)}>
                {blockedReason}
              </span>
            )}
            {detail && <span {...stylex.props(styles.meta)}>{detail}</span>}
          </div>
        </div>
        {canManage &&
          (confirming || deleting ? (
            <div
              role="group"
              aria-label={`Delete ${row.label}?`}
              {...stylex.props(styles.confirm)}
            >
              <span>Delete this key?</span>
              <Button
                type="button"
                size="xs"
                variant="danger"
                aria-busy={deleting}
                disabled={deleting}
                onClick={() => dispatch({ kind: "confirm-delete", id: row.id })}
              >
                <PendingLabel
                  pending={deleting}
                  label="Confirm delete"
                  busy="Deleting…"
                />
              </Button>
              <Button
                type="button"
                size="xs"
                variant="ghost"
                autoFocus
                disabled={deleting}
                onClick={() => dispatch({ kind: "cancel" })}
              >
                Cancel
              </Button>
            </div>
          ) : (
            <div {...stylex.props(styles.actions)}>
              <IconButton
                label={`Re-verify ${row.label}`}
                aria-busy={verifying}
                title={blockedReason ?? "Re-verify with the provider"}
                aria-describedby={blockedReason ? reasonId : undefined}
                size="sm"
                variant="ghost"
                disabled={busy || !row.usable || !row.supports_verification}
                onClick={() => dispatch({ kind: "verify", id: row.id })}
              >
                <DelayedSpinner
                  pending={verifying}
                  size={14}
                  idle={<RefreshCw size={14} aria-hidden="true" />}
                />
              </IconButton>
              <IconButton
                ref={editRef}
                label={`Edit ${row.label}`}
                title="Edit credential settings"
                size="sm"
                variant="ghost"
                disabled={busy || editing}
                onClick={() => dispatch({ kind: "edit", id: row.id })}
              >
                <Pencil size={14} aria-hidden="true" />
              </IconButton>
              <IconButton
                ref={deleteRef}
                label={`Delete ${row.label}`}
                title="Delete key"
                size="sm"
                variant="danger"
                disabled={busy}
                onClick={() => dispatch({ kind: "ask-delete", id: row.id })}
              >
                <Trash2 size={14} aria-hidden="true" />
              </IconButton>
            </div>
          ))}
      </div>
      {editing && (
        <EditCredentialForm
          workspaceId={workspaceId}
          row={row}
          state={state}
          dispatch={dispatch}
        />
      )}
      {notice && (
        <CredentialCallout
          tone={notice.tone}
          title={notice.tone === "danger" ? "Failed" : "Done"}
        >
          {notice.message}
        </CredentialCallout>
      )}
    </li>
  );
}

function CredentialList({
  workspaceId,
  canManage,
  providers,
  initialProvider,
}: {
  workspaceId: string;
  canManage: boolean;
  providers: readonly CredentialProvider[];
  initialProvider?: string;
}) {
  const { data, error, isLoading, mutate } = useSWR(
    ["provider-credentials", workspaceId],
    () => listCredentials(workspaceId),
  );
  const listRef = React.useRef<HTMLDivElement>(null);
  const [state, dispatch] = useEffectReducer(
    credentialListReducer,
    { kind: "idle" },
    (effect, dispatch) => {
      const fail = (cause: unknown) =>
        dispatch({
          kind: "failed",
          id: effect.id,
          ...credentialVerificationFailure(cause),
        });
      if (effect.kind === "delete") {
        const rows = Array.from(
          listRef.current?.querySelectorAll<HTMLElement>(
            "[data-credential-row]",
          ) ?? [],
        );
        const index = rows.findIndex(
          (row) => row.dataset.credentialRow === effect.id,
        );
        const row = rows[index];
        const destination =
          rows[index + 1] ??
          rows[index - 1] ??
          document.getElementById("workspace-credentials-heading");
        void deleteCredential(workspaceId, effect.id)
          .then(() => {
            if (
              row?.isConnected &&
              (row.contains(document.activeElement) ||
                document.activeElement === document.body)
            )
              destination?.focus();
            return mutate();
          })
          .then(
            () => dispatch({ kind: "done", id: effect.id, tone: "neutral" }),
            fail,
          );
        return;
      }
      const request =
        effect.kind === "verify"
          ? reverifyCredential(workspaceId, effect.id)
          : updateCredential(workspaceId, effect.id, effect.body);
      const rotated = effect.kind === "verify" || effect.body.value != null;
      void request.then(async (updated) => {
        await mutate();
        dispatch({
          kind: "done",
          id: effect.id,
          tone: rotated
            ? credentialStatusTone(updated.verification_status)
            : "success",
          message: rotated
            ? (updated.verification_message ??
              credentialStatusLabel[updated.verification_status])
            : effect.body.label
              ? `Renamed to “${updated.label}”.`
              : "Curated options saved.",
        });
      }, fail);
    },
    { flush: "sync" },
  );
  return (
    <div ref={listRef} {...stylex.props(styles.list)}>
      {isLoading ? (
        <p role="status" {...stylex.props(styles.muted)}>
          Loading credentials…
        </p>
      ) : error ? (
        <Notice
          tone="danger"
          action={
            <Button variant="secondary" size="xs" onClick={() => void mutate()}>
              Retry
            </Button>
          }
        >
          Credentials could not be loaded.
        </Notice>
      ) : data && data.length > 0 ? (
        <ul {...stylex.props(styles.rows)}>
          {data.map((row) => (
            <CredentialRow
              key={row.id}
              workspaceId={workspaceId}
              row={row}
              canManage={canManage}
              state={state}
              dispatch={dispatch}
            />
          ))}
        </ul>
      ) : (
        <p {...stylex.props(styles.empty)}>
          <KeyRound size={15} aria-hidden="true" />
          <span>
            {canManage
              ? "No keys in this workspace yet."
              : "No keys in this workspace yet. Ask a workspace owner to add one."}
          </span>
        </p>
      )}
      {canManage && (
        <CredentialForm
          workspaceId={workspaceId}
          providers={providers}
          initialPreset={initialProvider}
          onSaved={() => mutate()}
        />
      )}
    </div>
  );
}

/** The Workspace's provider keys: one list, owned by the Workspace. */
export function WorkspaceCredentials({
  workspaceId,
  canManage,
  canView,
  initialProvider,
}: {
  workspaceId: string;
  canManage: boolean;
  canView: boolean;
  /** A provider preset to open "Add key" with (the one-shot `?provider=`). */
  initialProvider?: string;
}) {
  const { data: registry } = useNodeRegistry(workspaceId);
  const byKind = new Map<string, CredentialProvider>();
  for (const node of registry?.nodes ?? []) {
    for (const input of node.secret_inputs ?? []) {
      const known = byKind.get(input.provider_kind);
      const fields = new Set([
        ...(known?.fields ?? []),
        ...input.config_dependencies,
      ]);
      byKind.set(input.provider_kind, {
        kind: input.provider_kind,
        fields: [...fields],
        curatableFields: [
          ...new Set([
            ...(known?.curatableFields ?? []),
            ...(input.curatable_fields ?? []),
          ]),
        ],
        supportsVerification:
          (known?.supportsVerification ?? false) || input.supports_verification,
      });
    }
  }
  const providers = [...byKind.values()].sort((left, right) =>
    providerDisplayName(left.kind).localeCompare(
      providerDisplayName(right.kind),
    ),
  );
  return (
    <section
      id="keys"
      {...stylex.props(settings.section)}
      aria-labelledby="workspace-credentials-heading"
    >
      <div {...stylex.props(settings.sectionHeading)}>
        <div>
          <h2
            tabIndex={-1}
            id="workspace-credentials-heading"
            {...stylex.props(settings.headingTitle)}
          >
            API keys
          </h2>
          <p {...stylex.props(settings.headingText)}>
            Keys let steps such as Read document use online services. Everyone
            in this workspace can use them; only owners can change them.
          </p>
        </div>
        <Vault
          size={18}
          aria-hidden="true"
          {...stylex.props(settings.headingIcon)}
        />
      </div>
      {canView ? (
        <CredentialList
          workspaceId={workspaceId}
          providers={providers}
          canManage={canManage}
          initialProvider={initialProvider}
        />
      ) : (
        <p {...stylex.props(styles.muted)}>
          Your role cannot see this workspace&rsquo;s keys.
        </p>
      )}
    </section>
  );
}
