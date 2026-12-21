"use client";

import { t } from "@/lib/i18n";
import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, LoaderCircle, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import {
  createCredential,
  credentialVerificationFailure,
  listCandidateCredentialFieldOptions,
  type Credential,
} from "@/lib/api";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { CredentialCallout } from "./CredentialBadge";
import {
  CredentialFieldOptions,
  readFieldOptionFilters,
} from "./CredentialFieldOptions";
import {
  credentialFormReducer,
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
  credentialHost,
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

const MONO_FONT = "ui-monospace, SFMono-Regular, Menlo, monospace";

const styles = stylex.create({
  stack: { display: "grid", gap: "6px" },
  form: {
    display: "grid",
    boxSizing: "border-box",
    minWidth: 0,
    gap: "14px",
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
  /** The step's one top row: the way back, then what the step is. */
  nav: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "6px",
  },
  /**
   * The way back, pulled out by the button's own inline padding so its arrow
   * sits on the content's left edge rather than indented from it.
   */
  back: {
    flexShrink: 0,
    marginInlineStart: "-10px",
    color: {
      default: tokens.colorSubtle,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
  },
  title: {
    margin: 0,
    minWidth: 0,
    flexGrow: 1,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
  },
  /** Two columns: the four known providers as a square, Custom underneath. */
  tiles: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "8px",
  },
  /** One preset: the provider's mark large and bare, its name beside it. */
  tile: {
    height: "auto",
    minWidth: 0,
    justifyContent: "flex-start",
    gap: "12px",
    paddingBlock: "12px",
    paddingInline: "12px",
    borderWidth: 0,
    borderRadius: tokens.radiusLg,
    backgroundColor: {
      default: tokens.colorSurface,
      ":hover:not(:disabled)": tokens.colorSurfaceRaised,
    },
    boxShadow: {
      default: `inset 0 0 0 1px ${tokens.colorBorder}`,
      ":hover:not(:disabled)": `inset 0 0 0 1px ${tokens.colorBorderStrong}`,
    },
    whiteSpace: "normal",
    textAlign: "start",
    lineHeight: 1.3,
  },
  /** An odd last tile takes the whole row instead of leaving half of it empty. */
  tileWide: { gridColumn: "1 / -1" },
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
  /** The chosen provider: its mark, its name, and the endpoint the key is for. */
  identity: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "12px",
  },
  identityText: { minWidth: 0, display: "grid", gap: "2px" },
  identityDetail: {
    margin: 0,
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  mono: { fontFamily: MONO_FONT },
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

const ICON_SIZE = 13;

/**
 * The name a key is saved under: what was typed, else the endpoint's host for
 * a key whose endpoint was typed in, else the provider's name.
 */
function defaultLabel(choice: ProviderChoice, baseUrl: string | undefined) {
  if (choice.preset.editUrl) {
    const host = credentialHost(baseUrl);
    if (host) return host;
  }
  return choice.preset.name;
}

/** The key the form holds now, or nothing while it is incomplete. */
function readCandidate(data: FormData, choice: ProviderChoice) {
  const label = data.get("label");
  const value = data.get("value");
  if (typeof value !== "string" || !value) return null;
  const config: Record<string, string> = {};
  for (const field of choiceFields(choice)) {
    const entry = data.get(field);
    if (typeof entry === "string" && entry.trim()) config[field] = entry.trim();
  }
  const typed = typeof label === "string" ? label.trim() : "";
  return {
    label: typed || defaultLabel(choice, config[BASE_URL_FIELD]),
    value,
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

function BackButton({
  label,
  disabled,
  onClick,
}: {
  label: string;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      size="sm"
      variant="ghost"
      disabled={disabled}
      data-credential-back="true"
      xstyle={styles.back}
      onClick={onClick}
    >
      <ArrowLeft size={ICON_SIZE} aria-hidden="true" />
      {label}
    </Button>
  );
}

/** Custom keys go last, so the known providers stay together at the top. */
function tileOrder(choices: readonly ProviderChoice[]) {
  return [
    ...choices.filter((choice) => !choice.preset.editUrl),
    ...choices.filter((choice) => choice.preset.editUrl),
  ];
}

/** Step 1: one tile per provider preset. */
function ProviderStep({
  choices,
  selected,
  bare,
  onBack,
  onCancel,
  onChoose,
}: {
  choices: readonly ProviderChoice[];
  /** The tile picked before coming back to this step, if any. */
  selected: string | undefined;
  bare: boolean;
  /** Back to whatever the host showed before the form. */
  onBack?: () => void;
  /** Close the form in place, where the host has nothing to go back to. */
  onCancel?: () => void;
  onChoose: (choice: ProviderChoice) => void;
}) {
  const tiles = tileOrder(choices);
  const oddLast = tiles.length % 2 === 1 ? tiles.length - 1 : -1;
  return (
    <div
      role="group"
      aria-label={t("key.form.choose")}
      data-credential-form="choosing"
      {...stylex.props(styles.form, bare && styles.formBare)}
    >
      <div {...stylex.props(styles.nav)}>
        {onBack && <BackButton label={t("key.form.back")} onClick={onBack} />}
        <h4 {...stylex.props(styles.title)}>{t("key.form.choose")}</h4>
        {onCancel && (
          <Button type="button" size="sm" variant="ghost" onClick={onCancel}>
            {t("app.dialog.cancel")}
          </Button>
        )}
      </div>
      <div {...stylex.props(styles.tiles)}>
        {tiles.map((choice, index) => (
          <Button
            key={choice.id}
            type="button"
            variant="secondary"
            data-provider-choice={choice.id}
            aria-pressed={choice.id === selected}
            xstyle={[styles.tile, index === oddLast && styles.tileWide]}
            onClick={() => onChoose(choice)}
          >
            <ProviderIcon name={choice.preset.icon} size="lg" />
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
 * Adds one provider key to the Workspace, in two steps: which provider
 * (skipped when there is only one), then the key and its endpoint. A key made
 * inside a Workspace always belongs to it. "Verify & save" asks the provider
 * about the key before keeping it, and "Save anyway" keeps a key the provider
 * could not be asked about.
 */
export function CredentialForm({
  workspaceId,
  providers,
  layout = "grid",
  keyLabel = t("key.form.key"),
  startOpen = false,
  initialPreset,
  onCancel,
  onSaved,
}: {
  workspaceId: string;
  providers: readonly CredentialProvider[];
  /** `grid` for the full page, `stack` for a narrow dialog slot. */
  layout?: "grid" | "stack";
  /** The key field's label, e.g. the node's own name for its secret. */
  keyLabel?: string;
  /** Open at the first step instead of behind an "Add credential" button. */
  startOpen?: boolean;
  /**
   * A provider preset id (or `kind:preset` choice id, or provider kind) to open
   * the key step with, once the providers that offer it have loaded.
   */
  initialPreset?: string;
  /**
   * Leaving the form: the host that opened it takes the slot back, through a
   * "Back" at the top. Without it the form closes itself with "Cancel".
   */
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
      void createCredential(effect.workspaceId, effect.body).then(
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
  /** The host of a typed-in endpoint: what an unnamed key will be called. */
  const [typedHost, setTypedHost] = React.useState<string | null>(null);
  const [hasCandidateKey, setHasCandidateKey] = React.useState(false);
  const formRef = React.useRef<HTMLFormElement>(null);
  const presetApplied = React.useRef(false);
  React.useEffect(() => {
    if (!initialPreset || presetApplied.current) return;
    const match = choices.find(
      (item) =>
        item.id === initialPreset ||
        item.preset.id === initialPreset ||
        item.provider.kind === initialPreset,
    );
    if (!match) return;
    presetApplied.current = true;
    // A one-shot deep link (`?provider=`) arriving after the providers load.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setChoiceId(match.id);
    dispatch({ kind: "open", choose: false });
  }, [choices, dispatch, initialPreset]);
  const choice =
    choices.find((item) => item.id === choiceId) ?? choices[0] ?? null;
  if (!choice) return null;

  const bare = layout === "stack" && startOpen;
  const close = () => {
    setHasCandidateKey(false);
    dispatch({ kind: "close" });
    onCancel?.();
  };

  if (state.kind === "closed" || state.kind === "saved") {
    return (
      <div {...stylex.props(styles.stack)}>
        {state.kind === "saved" && (
          <CredentialCallout
            tone={credentialStatusTone(state.saved.verification_status)}
            title={t("key.form.saved", { label: state.saved.label })}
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
          {t("key.form.add")}
        </Button>
      </div>
    );
  }

  if (state.kind === "choosing") {
    return (
      <ProviderStep
        choices={choices}
        selected={choiceId}
        bare={bare}
        onBack={onCancel}
        onCancel={onCancel ? undefined : close}
        onChoose={(next) => {
          setChoiceId(next.id);
          setTypedHost(null);
          setHasCandidateKey(false);
          dispatch({ kind: "choose" });
        }}
      />
    );
  }

  const { provider, preset } = choice;
  const saving = state.kind === "saving";
  const canSaveAnyway = state.kind === "failed" && state.canSave;
  const canVerify = provider.supportsVerification !== false;
  const presetUrl = preset.baseUrl || provider.defaults?.[BASE_URL_FIELD];
  const showUrlInput = preset.editUrl || !presetUrl;
  const fixedUrl = showUrlInput ? null : presetUrl;
  const configFields = choiceFields(choice).filter(
    (field) => field !== BASE_URL_FIELD || showUrlInput,
  );
  const submitLabel = canVerify
    ? saving
      ? t("key.form.verifying")
      : t("key.form.verify")
    : saving
      ? t("key.form.saving")
      : t("app.dialog.save");
  // One way back: to the tiles when there were tiles, else out to the host.
  const back = canChoose
    ? {
        label: t("key.form.providers"),
        onClick: () => dispatch({ kind: "change-provider" }),
      }
    : onCancel
      ? { label: t("key.form.back"), onClick: onCancel }
      : null;

  return (
    <form
      ref={formRef}
      aria-label={t("key.form.add")}
      data-credential-form={state.kind}
      data-provider-preset={preset.id}
      {...stylex.props(styles.form, bare && styles.formBare)}
      onChange={(event) => {
        const target = event.target;
        if (target instanceof HTMLInputElement) {
          if (target.name === BASE_URL_FIELD) {
            setTypedHost(credentialHost(target.value.trim()));
          } else if (target.name === "value") {
            setHasCandidateKey(target.value.trim().length > 0);
          }
        }
        dispatch({ kind: "edit" });
      }}
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) return;
        const data = new FormData(event.currentTarget);
        const candidate = readCandidate(data, choice);
        if (!candidate) return;
        const fieldOptionFilters = readFieldOptionFilters(
          data,
          provider.curatableFields ?? [],
        );
        const save_if_unverified =
          event.nativeEvent instanceof SubmitEvent &&
          event.nativeEvent.submitter?.getAttribute("value") === "save-anyway";
        dispatch({
          kind: "submit",
          workspaceId,
          body: {
            provider_kind: provider.kind,
            label: candidate.label,
            value: candidate.value,
            verify: canVerify,
            verify_config: candidate.config,
            save_if_unverified,
            ...(fieldOptionFilters && {
              field_option_filters: fieldOptionFilters,
            }),
          },
        });
      }}
    >
      {back && (
        <div {...stylex.props(styles.nav)}>
          <BackButton
            label={back.label}
            disabled={saving}
            onClick={back.onClick}
          />
        </div>
      )}
      <div {...stylex.props(styles.identity)}>
        <ProviderIcon name={preset.icon} size="lg" />
        <div {...stylex.props(styles.identityText)}>
          <h4 {...stylex.props(styles.title)}>{preset.name}</h4>
          {fixedUrl ? (
            <p
              data-credential-url="fixed"
              title={fixedUrl}
              {...stylex.props(styles.identityDetail, styles.mono)}
            >
              <input type="hidden" name={BASE_URL_FIELD} value={fixedUrl} />
              {fixedUrl}
            </p>
          ) : (
            <p {...stylex.props(styles.identityDetail)}>{preset.description}</p>
          )}
        </div>
      </div>
      <div
        {...stylex.props(
          styles.fields,
          layout === "stack" ? styles.fieldsStack : styles.fieldsGrid,
        )}
      >
        {configFields.map((field) => (
          <Field
            key={`${choice.id}:${field}`}
            label={credentialFieldLabel(field)}
            xstyle={field === BASE_URL_FIELD ? styles.wide : undefined}
          >
            <TextInput
              name={field}
              type="url"
              mono
              placeholder={t("key.form.url")}
              defaultValue={
                field === BASE_URL_FIELD
                  ? presetUrl
                  : provider.defaults?.[field]
              }
              disabled={saving}
              required
            />
          </Field>
        ))}
        <Field label={keyLabel}>
          <TextInput
            name="value"
            placeholder={preset.keyHint ?? t("key.form.paste")}
            type="password"
            mono
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
            data-1p-ignore
            data-lpignore="true"
            data-bwignore
            disabled={saving}
            required
          />
        </Field>
        <Field label={t("key.form.name")} aside={t("key.form.optional")}>
          <TextInput
            name="label"
            placeholder={(preset.editUrl && typedHost) || preset.name}
            maxLength={160}
            disabled={saving}
          />
        </Field>
      </div>
      {provider.curatableFields?.map((fieldName) => (
        <CredentialFieldOptions
          key={`${choice.id}:${fieldName}`}
          fieldName={fieldName}
          disabled={saving}
          canLoadCatalog={hasCandidateKey}
          onLoadCatalog={async () => {
            const form = formRef.current;
            if (!form) throw new Error("Missing credential form");
            const candidate = readCandidate(new FormData(form), choice);
            if (!candidate) throw new Error(t("key.form.enter"));
            return listCandidateCredentialFieldOptions(workspaceId, fieldName, {
              provider_kind: provider.kind,
              value: candidate.value,
              config: candidate.config,
            });
          }}
        />
      ))}
      {state.kind === "failed" && (
        <CredentialCallout
          tone={state.canSave ? "warning" : "danger"}
          title={
            state.canSave ? t("key.form.notVerified") : t("key.form.notSaved")
          }
        >
          {state.message}
        </CredentialCallout>
      )}
      <div {...stylex.props(styles.actions)}>
        <Button type="submit" size="sm" variant="primary" disabled={saving}>
          {saving ? <Spinner /> : null}
          {submitLabel}
        </Button>
        {canSaveAnyway && (
          <Button
            type="submit"
            value="save-anyway"
            size="sm"
            variant="secondary"
            disabled={saving}
          >
            {t("key.form.saveAnyway")}
          </Button>
        )}
        {!onCancel && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={saving}
            xstyle={styles.push}
            onClick={close}
          >
            {t("app.dialog.cancel")}
          </Button>
        )}
      </div>
    </form>
  );
}
