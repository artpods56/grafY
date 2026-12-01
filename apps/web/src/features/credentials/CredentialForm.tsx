"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, FlaskConical, LoaderCircle, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { SegmentedControl } from "@/components/ui/segmented-control";
import {
  createCredential,
  credentialVerificationFailure,
  verifyCredential,
  type Credential,
  type CredentialLocation,
  type CredentialScope,
} from "@/lib/api";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { CredentialCallout } from "./CredentialBadge";
import {
  checkAllowsSaveAnyway,
  credentialFormReducer,
  type CredentialCandidate,
  type CredentialCheck,
  type CredentialFormState,
} from "./credential-form-state";
import {
  credentialFieldLabel,
  credentialStatusLabel,
  credentialStatusTone,
} from "./credential-display";
import {
  BASE_URL_FIELD,
  choiceFields,
  providerChoices,
  type CredentialProvider,
  type ProviderChoice,
} from "./provider-presets";
import { ProviderIcon } from "./ProviderIcon";

export { credentialStatusLabel } from "./credential-display";
export type { CredentialProvider } from "./provider-presets";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const styles = stylex.create({
  stack: { display: "grid", gap: "6px" },
  form: {
    display: "grid",
    boxSizing: "border-box",
    minWidth: 0,
    gap: "12px",
    padding: "14px",
    borderRadius: tokens.radiusLg,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorSurface,
  },
  /** Inside a dialog slot the slot is the frame: no second border around it. */
  formBare: {
    padding: 0,
    borderWidth: 0,
    borderRadius: 0,
    backgroundColor: "transparent",
  },
  header: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "10px",
  },
  headerText: { minWidth: 0, display: "grid", gap: "2px", flexGrow: 1 },
  title: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
  },
  subtitle: {
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
  },
  tiles: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))",
    gap: "8px",
    padding: "6px",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurfaceSunken,
    boxShadow: `inset 0 1px 2px light-dark(rgba(15, 23, 42, 0.06), rgba(0, 0, 0, 0.45)), inset 0 0 0 1px ${tokens.colorBorder}`,
  },
  tile: {
    height: "auto",
    minWidth: 0,
    justifyContent: "flex-start",
    gap: "10px",
    paddingBlock: "10px",
    paddingInline: "10px",
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurfaceElevated,
    boxShadow: {
      default: `inset 0 1px 0 light-dark(rgba(255, 255, 255, 0.92), rgba(255, 255, 255, 0.14)), inset 0 0 0 1px ${tokens.colorBorder}, ${tokens.shadowNode}`,
      ":hover": `inset 0 1px 0 light-dark(rgba(255, 255, 255, 0.95), rgba(255, 255, 255, 0.2)), inset 0 0 0 1px ${tokens.colorBorderStrong}, ${tokens.shadowNodeRaised}`,
    },
    whiteSpace: "normal",
    textAlign: "start",
    lineHeight: 1.3,
  },
  tileText: { minWidth: 0, display: "grid", gap: "2px" },
  tileName: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
  },
  tileDescription: {
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 400,
  },
  scope: { display: "grid", gap: "3px" },
  helper: {
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
  },
  fields: { display: "grid", gap: "10px" },
  /** Two columns where there is room: the full-page credential manager. */
  fieldsGrid: {
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@media (min-width: 720px)": "repeat(2, minmax(0, 1fr))",
    },
    gap: "10px 12px",
  },
  /** One column: a narrow dialog, where a URL needs the whole line. */
  fieldsStack: { gridTemplateColumns: "minmax(0, 1fr)" },
  wide: { gridColumn: "1 / -1" },
  /** A preset's fixed endpoint, said quietly with a way to change it. */
  url: {
    gridColumn: "1 / -1",
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingBlock: "6px",
    paddingInline: "9px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    boxShadow: `inset 0 1px 2px light-dark(rgba(15, 23, 42, 0.05), rgba(0, 0, 0, 0.35)), inset 0 0 0 1px ${tokens.colorBorder}`,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
  },
  urlValue: {
    minWidth: 0,
    overflow: "hidden",
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: "6px",
  },
  push: { marginInlineStart: "auto" },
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

const SCOPE_HELP: Record<CredentialScope, string> = {
  personal: "Only you can use this key.",
  shared: "Members who can run graphs in this workspace can use it.",
};

const ICON_SIZE = 13;

function credentialLocation(
  scope: CredentialScope,
  workspaceId: string,
): CredentialLocation {
  return scope === "shared" ? { scope, workspaceId } : { scope: "personal" };
}

/** The candidate key the form holds now, or nothing while it is incomplete. */
function readCandidate(
  form: HTMLFormElement,
  choice: ProviderChoice,
): (CredentialCandidate & { label: string }) | null {
  const data = new FormData(form);
  const label = data.get("label");
  const value = data.get("value");
  if (typeof value !== "string" || !value) return null;
  const config = Object.fromEntries(
    choiceFields(choice).flatMap((field) => {
      const entry = data.get(field);
      return typeof entry === "string" && entry.trim()
        ? [[field, entry.trim()]]
        : [];
    }),
  );
  return {
    // An unnamed key takes its provider's name.
    label: (typeof label === "string" && label.trim()) || choice.preset.name,
    value,
    provider_kind: choice.provider.kind,
    config,
  };
}

function Spinner() {
  return (
    <LoaderCircle
      size={ICON_SIZE}
      aria-hidden="true"
      {...stylex.props(styles.spinner)}
    />
  );
}

function CheckCallout({ check }: { check: CredentialCheck }) {
  if (check.kind === "error") {
    return (
      <CredentialCallout tone="danger" title="Test failed">
        {check.message}
      </CredentialCallout>
    );
  }
  const { status, message, account_hint } = check.verification;
  return (
    <CredentialCallout
      tone={credentialStatusTone(status)}
      title={credentialStatusLabel[status]}
    >
      {[message, account_hint].filter(Boolean).join(" · ")}
    </CredentialCallout>
  );
}

/** Step 1: one tile per provider preset. */
function ProviderStep({
  choices,
  selected,
  bare,
  onChoose,
  onBack,
}: {
  choices: readonly ProviderChoice[];
  selected: string;
  bare: boolean;
  onChoose: (choice: ProviderChoice) => void;
  /** Leave without a provider; absent when the host draws its own way back. */
  onBack?: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Choose a provider"
      data-credential-form="choosing"
      {...stylex.props(styles.form, bare && styles.formBare)}
    >
      <div {...stylex.props(styles.header)}>
        <div {...stylex.props(styles.headerText)}>
          <h4 {...stylex.props(styles.title)}>Choose a provider</h4>
          <p {...stylex.props(styles.subtitle)}>
            Pick where the key comes from; you paste it next.
          </p>
        </div>
        {onBack && (
          <Button type="button" size="sm" variant="ghost" onClick={onBack}>
            Cancel
          </Button>
        )}
      </div>
      <div {...stylex.props(styles.tiles)}>
        {choices.map((choice) => (
          <Button
            key={choice.id}
            type="button"
            variant="secondary"
            data-provider-choice={choice.id}
            aria-pressed={choice.id === selected}
            xstyle={styles.tile}
            onClick={() => onChoose(choice)}
          >
            <ProviderIcon name={choice.preset.icon} size="md" framed />
            <span {...stylex.props(styles.tileText)}>
              <span {...stylex.props(styles.tileName)}>
                {choice.preset.name}
              </span>
              <span {...stylex.props(styles.tileDescription)}>
                {choice.preset.description}
              </span>
            </span>
          </Button>
        ))}
      </div>
    </div>
  );
}

/**
 * Adds one provider key to the personal or the shared vault, in two steps:
 * which provider (skipped when there is only one), then the key, its endpoint
 * and its scope. "Test key" checks the pasted key without saving it; "Verify &
 * save" checks it and saves it, and "Save anyway" keeps a key the provider
 * could not be asked about.
 */
export function CredentialForm({
  workspaceId,
  providers,
  scopes,
  layout = "grid",
  keyLabel = "API key",
  startOpen = false,
  onCancel,
  onSaved,
}: {
  workspaceId: string;
  providers: readonly CredentialProvider[];
  scopes: readonly CredentialScope[];
  /** `grid` for the full page, `stack` for a narrow dialog slot. */
  layout?: "grid" | "stack";
  /** The key field's label, e.g. the node's own name for its secret. */
  keyLabel?: string;
  /** Open at the first step instead of behind an "Add credential" button. */
  startOpen?: boolean;
  /** Leaving the form: the host that opened it takes the slot back. */
  onCancel?: () => void;
  onSaved: (saved: Credential) => Promise<unknown>;
}) {
  const choices = React.useMemo(() => providerChoices(providers), [providers]);
  const canChoose = choices.length > 1;
  const [state, dispatch] = useEffectReducer(
    credentialFormReducer,
    (): CredentialFormState =>
      !startOpen
        ? { kind: "closed" }
        : canChoose
          ? { kind: "choosing" }
          : { kind: "editing" },
    (effect, dispatch) => {
      if (effect.kind === "test") {
        void verifyCredential(effect.location, effect.candidate).then(
          (verification) => dispatch({ kind: "tested", verification }),
          (error: unknown) =>
            dispatch({
              kind: "test-failed",
              message: credentialVerificationFailure(error).message,
            }),
        );
        return;
      }
      void createCredential(effect.location, effect.body).then(
        (saved) => {
          dispatch({ kind: "resolve", saved });
          void onSaved(saved).catch(() => undefined);
        },
        (error: unknown) =>
          dispatch({ kind: "reject", ...credentialVerificationFailure(error) }),
      );
    },
    { flush: "sync" },
  );
  const [choiceId, setChoiceId] = React.useState<string>();
  const [urlOpen, setUrlOpen] = React.useState(false);
  const [scope, setScope] = React.useState<CredentialScope>();
  const choice =
    choices.find((item) => item.id === choiceId) ?? choices[0] ?? null;
  const activeScope =
    scope && scopes.includes(scope) ? scope : (scopes[0] ?? "personal");
  if (!choice || scopes.length === 0) return null;

  const bare = layout === "stack" && startOpen;
  const close = () => {
    dispatch({ kind: "close" });
    onCancel?.();
  };

  if (state.kind === "closed" || state.kind === "saved") {
    return (
      <div {...stylex.props(styles.stack)}>
        {state.kind === "saved" && (
          <CredentialCallout
            tone={credentialStatusTone(state.saved.verification_status)}
            title={`Saved “${state.saved.label}”`}
          >
            {state.saved.verification_message ??
              credentialStatusLabel[state.saved.verification_status]}
          </CredentialCallout>
        )}
        <Button
          type="button"
          size="sm"
          variant="dashed"
          block
          onClick={() => dispatch({ kind: "open", choose: canChoose })}
        >
          <Plus size={ICON_SIZE} aria-hidden="true" />
          Add credential
        </Button>
      </div>
    );
  }

  if (state.kind === "choosing") {
    return (
      <ProviderStep
        choices={choices}
        selected={choice.id}
        bare={bare}
        onBack={onCancel ? undefined : close}
        onChoose={(next) => {
          setChoiceId(next.id);
          setUrlOpen(next.preset.editUrl);
          dispatch({ kind: "choose" });
        }}
      />
    );
  }

  const { provider, preset } = choice;
  const saving = state.kind === "saving";
  const testing = state.kind === "testing";
  const busy = saving || testing;
  const check = state.kind === "editing" ? state.check : undefined;
  const canSaveAnyway =
    (state.kind === "failed" && state.canSave) || checkAllowsSaveAnyway(check);
  const canTest = provider.supportsVerification !== false;
  const presetUrl = preset.baseUrl || provider.defaults?.[BASE_URL_FIELD];
  const showUrlInput = urlOpen || preset.editUrl || !presetUrl;

  return (
    <form
      aria-label="Add credential"
      data-credential-form={state.kind}
      data-provider-preset={preset.id}
      {...stylex.props(styles.form, bare && styles.formBare)}
      onChange={(event) => {
        const target = event.target;
        dispatch({
          kind: "edit",
          field: target instanceof HTMLInputElement ? target.name : "",
        });
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        const candidate = readCandidate(event.currentTarget, choice);
        if (!candidate) return;
        const save_if_unverified =
          event.nativeEvent instanceof SubmitEvent &&
          event.nativeEvent.submitter?.getAttribute("value") === "save-anyway";
        dispatch({
          kind: "submit",
          location: credentialLocation(activeScope, workspaceId),
          body: {
            provider_kind: candidate.provider_kind,
            label: candidate.label,
            value: candidate.value,
            verify: true,
            verify_config: candidate.config,
            save_if_unverified,
          },
        });
      }}
    >
      <div {...stylex.props(styles.header)}>
        <ProviderIcon name={preset.icon} size="md" framed />
        <div {...stylex.props(styles.headerText)}>
          <h4 {...stylex.props(styles.title)}>{preset.name}</h4>
          <p {...stylex.props(styles.subtitle)}>{preset.description}</p>
        </div>
        {canChoose && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={() => dispatch({ kind: "change-provider" })}
          >
            <ArrowLeft size={ICON_SIZE} aria-hidden="true" />
            Change
          </Button>
        )}
      </div>
      <div
        {...stylex.props(
          styles.fields,
          layout === "stack" ? styles.fieldsStack : styles.fieldsGrid,
        )}
      >
        <Field label={keyLabel}>
          <TextInput
            name="value"
            placeholder={preset.keyHint ?? "Paste key"}
            type="password"
            mono
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            disabled={busy}
            required
          />
        </Field>
        <Field label="Name" aside="Optional">
          <TextInput
            name="label"
            placeholder={preset.name}
            maxLength={160}
            disabled={busy}
          />
        </Field>
        {choiceFields(choice).map((field) => {
          if (field === BASE_URL_FIELD && !showUrlInput) {
            return (
              <div
                key={field}
                data-credential-url="collapsed"
                {...stylex.props(styles.url)}
              >
                <input type="hidden" name={field} value={presetUrl} />
                <span>Endpoint</span>
                <span title={presetUrl} {...stylex.props(styles.urlValue)}>
                  {presetUrl}
                </span>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost"
                  disabled={busy}
                  aria-label="Edit endpoint"
                  onClick={() => setUrlOpen(true)}
                >
                  Edit
                </Button>
              </div>
            );
          }
          return (
            <Field
              key={`${choice.id}:${field}`}
              label={credentialFieldLabel(field)}
              xstyle={field === BASE_URL_FIELD ? styles.wide : undefined}
            >
              <TextInput
                name={field}
                type="url"
                mono
                placeholder="https://…"
                defaultValue={
                  field === BASE_URL_FIELD
                    ? presetUrl
                    : provider.defaults?.[field]
                }
                disabled={busy}
                required
              />
            </Field>
          );
        })}
      </div>
      {scopes.length > 1 && (
        <div {...stylex.props(styles.scope)}>
          <SegmentedControl
            size="md"
            aria-label="Credential scope"
            value={activeScope}
            disabled={busy}
            options={scopes.map((option) => ({
              value: option,
              label: option === "personal" ? "Personal" : "Shared",
            }))}
            onValueChange={setScope}
          />
          <p {...stylex.props(styles.helper)}>{SCOPE_HELP[activeScope]}</p>
        </div>
      )}
      {check && <CheckCallout check={check} />}
      {state.kind === "failed" && (
        <CredentialCallout
          tone={state.canSave ? "warning" : "danger"}
          title={state.canSave ? "Not verified" : "Not saved"}
        >
          {state.message}
        </CredentialCallout>
      )}
      <div {...stylex.props(styles.actions)}>
        <Button type="submit" size="sm" variant="primary" disabled={busy}>
          {saving ? <Spinner /> : null}
          {saving ? "Verifying…" : "Verify & save"}
        </Button>
        {canSaveAnyway && (
          <Button
            type="submit"
            value="save-anyway"
            size="sm"
            variant="secondary"
            disabled={busy}
          >
            Save anyway
          </Button>
        )}
        {canTest && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busy}
            onClick={(event) => {
              const form = event.currentTarget.form;
              if (!form) return;
              // Testing needs the key and its settings, not a name.
              for (const element of form.elements) {
                if (
                  element instanceof HTMLInputElement &&
                  element.name !== "label" &&
                  !element.reportValidity()
                ) {
                  return;
                }
              }
              const candidate = readCandidate(form, choice);
              if (!candidate) return;
              dispatch({
                kind: "test",
                location: credentialLocation(activeScope, workspaceId),
                candidate: {
                  provider_kind: candidate.provider_kind,
                  value: candidate.value,
                  config: candidate.config,
                },
              });
            }}
          >
            {testing ? (
              <Spinner />
            ) : (
              <FlaskConical size={ICON_SIZE} aria-hidden="true" />
            )}
            {testing ? "Testing…" : "Test key"}
          </Button>
        )}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={busy}
          xstyle={styles.push}
          onClick={close}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}
