"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Check, ChevronDown, LoaderCircle, RefreshCw } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { credentialFieldLabel } from "@/features/credentials/credential-display";
import {
  BASE_URL_FIELD,
  providerPresets,
  type CredentialProvider,
} from "@/features/credentials/provider-presets";
import { ProviderIcon } from "@/features/credentials/ProviderIcon";
import {
  createCredential,
  credentialVerificationFailure,
  type CreateCredential,
  type Credential,
} from "@/lib/api";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  initialVaultKeyDraft,
  vaultKeyDraftReducer,
  vaultKeyDraftView,
} from "./vault-key-draft";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

/** The row arriving where the list ends: the same soft blur the marks use. */
const arrive = stylex.keyframes({
  from: { opacity: 0, filter: "blur(4px)", transform: "translateY(-2px)" },
  to: { opacity: 1, filter: "blur(0px)", transform: "translateY(0)" },
});

const styles = stylex.create({
  /**
   * Matches the key rows' exact 28px mark + 12px gap + text + 28px check grid:
   * logo on row 1, quiet "Key" / "URL" labels on the left rail below it, name
   * and inputs aligned down the rows' text axis, and one quiet 28px verify/save
   * check aligned with the rows' right column.
   */
  row: {
    minWidth: 0,
    display: "grid",
    gridTemplateColumns: "28px minmax(0, 1fr) 28px",
    columnGap: "12px",
    rowGap: "6px",
    alignItems: "center",
    margin: 0,
    marginTop: "2px",
    paddingBlock: "10px",
    paddingInlineStart: "11px",
    paddingInlineEnd: "8px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusMd,
    backgroundColor: "transparent",
    animationName: arrive,
    animationDuration: {
      default: "200ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationTimingFunction: "cubic-bezier(0.2, 0, 0, 1)",
  },
  submit: {
    width: "28px",
    height: "28px",
    color: {
      default: tokens.colorTextEmphasis,
      ":disabled": tokens.colorSubtle,
    },
  },
  submitBusy: {
    color: {
      default: tokens.colorTextEmphasis,
      ":disabled": tokens.colorTextEmphasis,
    },
  },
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
  spinner: {
    animationName: spin,
    animationDuration: {
      default: "900ms",
      "@media (prefers-reduced-motion: reduce)": "0s",
    },
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
  },
  /** Unboxed provider mark on the exact 28px column; subtle chevron says it opens. */
  markButton: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "28px",
    height: "28px",
    boxSizing: "border-box",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
      ":is([data-popup-open])": tokens.colorHover,
    },
    color: tokens.colorMuted,
    cursor: { default: "pointer", ":disabled": "default" },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "1px",
    transitionProperty: "background-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  markCaret: {
    position: "absolute",
    insetInlineEnd: "-2px",
    insetBlockEnd: "-2px",
    display: "grid",
    placeItems: "center",
    width: "12px",
    height: "12px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorSurface,
    color: tokens.colorMuted,
  },
  markFixed: {
    display: "grid",
    placeItems: "center",
    width: "28px",
    height: "28px",
  },
  /** Quiet field label tucked into the 28px left rail under the logo. */
  railLabel: {
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    textAlign: "center",
    userSelect: "none",
  },
  /** Editable name aligned to the exact text edge of the rows above. */
  name: {
    width: "100%",
    minWidth: 0,
    height: "26px",
    boxSizing: "border-box",
    margin: 0,
    marginInline: "-6px",
    paddingInline: "6px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorBorder,
      ":focus": tokens.colorAccentBorder,
    },
    borderRadius: tokens.radiusSm,
    backgroundColor: "transparent",
    color: tokens.colorTextEmphasis,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeMd,
    fontWeight: 550,
    outline: "none",
    "::placeholder": { color: tokens.colorSubtle, fontWeight: 400 },
  },
  /** Compact inline input aligned with the key name above it. */
  field: {
    gridColumn: "2 / -1",
    height: "30px",
    paddingInline: "9px",
    borderRadius: tokens.radiusSm,
    fontSize: tokens.fontSizeXs,
    letterSpacing: "0.02em",
  },
  /** What the save came to, aligned under the inputs. */
  message: {
    gridColumn: "2 / -1",
    margin: 0,
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    columnGap: "10px",
    rowGap: "4px",
    paddingTop: "2px",
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.4,
  },
  messageDanger: { color: tokens.colorDanger },
  messageWarning: { color: tokens.colorWarning },
  /** The menu sits over the dialog it opens from. */
  menuLayer: { zIndex: 110 },
  menuItem: { minHeight: "40px", paddingBlock: "4px", gap: "10px" },
  menuChoice: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: "10px",
  },
  menuText: { minWidth: 0, display: "grid", gap: "1px" },
  menuName: {
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontWeight: 550,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  menuDetail: {
    overflow: "hidden",
    color: tokens.colorSubtle,
    fontSize: "10.5px",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
});

function isUrlField(field: string) {
  return field === BASE_URL_FIELD || field.endsWith("_url");
}

/** Inputs a password manager should leave alone: this key is the provider's. */
const NOT_A_LOGIN = {
  autoComplete: "off",
  autoCapitalize: "none",
  spellCheck: false,
  "data-1p-ignore": true,
  "data-lpignore": "true",
  "data-bwignore": true,
} as const;

/**
 * A new Workspace key, typed into the node's key list as one more row: the
 * provider's mark (a menu when the kind offers several), the key's name and
 * the key itself, and a check in the rows' check column that verifies and
 * saves it. Escape or the cross puts the row away; the list never leaves.
 */
export function VaultKeyDraft({
  workspaceId,
  provider,
  create,
  autoFocus = true,
  onCancel,
  onSaved,
}: {
  workspaceId: string;
  provider: CredentialProvider;
  /** Adds the key to the Workspace: the API's create unless the host has its own. */
  create?: (body: CreateCredential) => Promise<Credential>;
  autoFocus?: boolean;
  onCancel?: () => void;
  onSaved: (saved: Credential) => void;
}) {
  const presets = React.useMemo(
    () => providerPresets(provider.kind),
    [provider.kind],
  );
  const reducer = React.useMemo(
    () => vaultKeyDraftReducer(provider, presets),
    [provider, presets],
  );
  const [draft, dispatch] = useEffectReducer(
    reducer,
    () => initialVaultKeyDraft(provider, presets),
    (effect, dispatch) => {
      const save = create ?? ((body) => createCredential(workspaceId, body));
      void save(effect.body).then(onSaved, (error: unknown) =>
        dispatch({ kind: "reject", ...credentialVerificationFailure(error) }),
      );
    },
    { flush: "sync" },
  );
  const [menuOpen, setMenuOpen] = React.useState(false);
  const keyInputId = React.useId();
  const view = vaultKeyDraftView(draft, provider, presets);
  const { preset } = view;
  const saving = draft.phase.kind === "saving";
  const failed = draft.phase.kind === "failed" ? draft.phase : null;
  const canVerify = provider.supportsVerification !== false;
  const submitLabel = failed ? "Retry" : canVerify ? "Verify and save" : "Save";
  // The fields are disabled while the save runs, which drops the caret; a
  // failed save hands it back to the key, so Enter checks it again.
  const keyRef = React.useRef<HTMLInputElement>(null);
  React.useEffect(() => {
    if (failed) keyRef.current?.focus();
  }, [failed]);

  return (
    <form
      aria-label="New key"
      data-vault-draft={draft.phase.kind}
      data-provider-preset={preset.id}
      aria-busy={saving || undefined}
      {...stylex.props(styles.row)}
      onSubmit={(event) => {
        event.preventDefault();
        dispatch({ kind: "submit", anyway: false });
      }}
      onKeyDown={(event) => {
        // When dismissible, Escape puts the draft row away without closing the
        // dialog around it. An open provider menu takes its own Escape first.
        if (event.key !== "Escape" || !onCancel) return;
        event.stopPropagation();
        if (isComposingKeyEvent(event.nativeEvent)) return;
        event.preventDefault();
        if (!saving && !menuOpen) onCancel();
      }}
    >
      {presets.length > 1 ? (
        <Menu open={menuOpen} onOpenChange={setMenuOpen}>
          <MenuTrigger
            type="button"
            aria-label={`Provider: ${preset.name}`}
            title="Change provider"
            disabled={saving}
            data-vault-draft-provider={preset.id}
            {...stylex.props(styles.markButton)}
          >
            <ProviderIcon name={preset.icon} size="md" />
            <span aria-hidden="true" {...stylex.props(styles.markCaret)}>
              <ChevronDown size={9} strokeWidth={2.6} />
            </span>
          </MenuTrigger>
          <MenuContent
            side="bottom"
            align="start"
            sideOffset={6}
            positionerXstyle={styles.menuLayer}
          >
            <MenuRadioGroup
              value={preset.id}
              onValueChange={(presetId: string) =>
                dispatch({ kind: "pick-preset", presetId })
              }
            >
              {presets.map((item) => (
                <MenuRadioItem
                  key={item.id}
                  value={item.id}
                  closeOnClick
                  data-vault-draft-choice={item.id}
                  xstyle={styles.menuItem}
                >
                  <span {...stylex.props(styles.menuChoice)}>
                    <ProviderIcon name={item.icon} size="sm" />
                    <span {...stylex.props(styles.menuText)}>
                      <span {...stylex.props(styles.menuName)}>
                        {item.name}
                      </span>
                      <span {...stylex.props(styles.menuDetail)}>
                        {item.description}
                      </span>
                    </span>
                  </span>
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
      ) : (
        <span {...stylex.props(styles.markFixed)}>
          <ProviderIcon name={preset.icon} size="md" />
        </span>
      )}

      <input
        name="label"
        aria-label="Key name"
        value={draft.name}
        placeholder={view.fallbackName}
        maxLength={160}
        disabled={saving}
        {...NOT_A_LOGIN}
        {...stylex.props(styles.name)}
        onChange={(event) =>
          dispatch({ kind: "edit-name", name: event.target.value })
        }
      />

      <IconButton
        type="submit"
        label={submitLabel}
        title={submitLabel}
        size="sm"
        variant="ghost"
        disabled={!view.ready || saving}
        aria-busy={saving || undefined}
        xstyle={[styles.submit, saving && styles.submitBusy]}
        data-vault-draft-submit={
          saving ? "busy" : view.ready ? "ready" : "idle"
        }
      >
        <span aria-hidden="true" {...stylex.props(styles.swap)}>
          <span
            {...stylex.props(
              styles.swapLayer,
              saving ? styles.swapHidden : styles.swapShown,
            )}
          >
            {failed ? (
              <RefreshCw size={14} strokeWidth={2} />
            ) : (
              <Check size={15} strokeWidth={2.2} />
            )}
          </span>
          <span
            {...stylex.props(
              styles.swapLayer,
              saving ? styles.swapShown : styles.swapHidden,
            )}
          >
            <LoaderCircle size={14} {...stylex.props(styles.spinner)} />
          </span>
        </span>
      </IconButton>

      <label htmlFor={keyInputId} {...stylex.props(styles.railLabel)}>
        Key
      </label>
      <TextInput
        id={keyInputId}
        ref={keyRef}
        name="value"
        aria-label="API key"
        type="password"
        mono
        placeholder={preset.keyHint ?? "Paste key"}
        value={draft.value}
        disabled={saving}
        required
        autoFocus={autoFocus}
        {...NOT_A_LOGIN}
        xstyle={styles.field}
        onChange={(event) =>
          dispatch({ kind: "edit-key", value: event.target.value })
        }
      />

      {view.fields.map((field) => {
        const fieldId = `${keyInputId}-${field}`;
        return (
          <React.Fragment key={field}>
            <label htmlFor={fieldId} {...stylex.props(styles.railLabel)}>
              {isUrlField(field) ? "URL" : credentialFieldLabel(field)}
            </label>
            <TextInput
              id={fieldId}
              name={field}
              aria-label={credentialFieldLabel(field)}
              type={isUrlField(field) ? "url" : "text"}
              mono
              placeholder={
                isUrlField(field) ? "https://…" : credentialFieldLabel(field)
              }
              value={draft.config[field] ?? ""}
              disabled={saving}
              required
              {...NOT_A_LOGIN}
              xstyle={styles.field}
              onChange={(event) =>
                dispatch({
                  kind: "edit-config",
                  field,
                  value: event.target.value,
                })
              }
            />
          </React.Fragment>
        );
      })}

      {failed && (
        <p
          role="alert"
          data-vault-draft-message={failed.canSave ? "warning" : "danger"}
          {...stylex.props(
            styles.message,
            failed.canSave ? styles.messageWarning : styles.messageDanger,
          )}
        >
          <span>{failed.message}</span>
          {failed.canSave && (
            // Not a submit: Enter on the row means verify again, and the
            // first submit button in the form is the one Enter presses.
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={() => dispatch({ kind: "submit", anyway: true })}
            >
              Save anyway
            </Button>
          )}
        </p>
      )}
    </form>
  );
}
