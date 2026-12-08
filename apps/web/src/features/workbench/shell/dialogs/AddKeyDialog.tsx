"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { phoneTouch } from "@/components/ui/touch-target";
import {
  CredentialForm,
  type CredentialProvider,
} from "@/features/credentials/CredentialForm";
import { providerDisplayName } from "@/features/credentials/credential-display";
import {
  credentialHost,
  inferPreset,
} from "@/features/credentials/provider-presets";
import { ProviderIcon } from "@/features/credentials/ProviderIcon";
import type { Credential, NodeSpec } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { frameDialogStyles as s } from "./dialogs.styles";

const localStyles = stylex.create({
  list: {
    display: "grid",
    gap: "6px",
  },
  credRow: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr) auto",
    alignItems: "center",
    gap: tokens.space2,
    width: "100%",
    paddingBlock: "8px",
    paddingInline: "10px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: tokens.colorSurface,
      ":hover:not(:disabled)": tokens.colorHover,
    },
    color: tokens.colorText,
    font: "inherit",
    textAlign: "start",
    cursor: {
      default: "pointer",
      ":disabled": "wait",
    },
  },
  credCopy: {
    minWidth: 0,
    display: "grid",
    gap: "2px",
  },
  credName: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  credMeta: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  credAction: {
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  footer: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: tokens.space2,
    paddingTop: tokens.space2,
  },
});

/** The engine a key is for: its card, its title and its secret slot. */
export interface AddKeyTarget {
  readonly engineNodeId: string;
  readonly engineTitle: string;
  readonly secretName: string;
  readonly spec: NodeSpec;
}

/** The provider the engine's secret slot names, as the key form takes it. */
export function engineKeyProvider(
  spec: NodeSpec,
  secretName: string,
): CredentialProvider | null {
  const input = (spec.secret_inputs ?? []).find(
    (candidate) => candidate.name === secretName,
  );
  if (!input) return null;
  return {
    kind: input.provider_kind,
    fields: [...input.config_dependencies],
    supportsVerification: input.supports_verification,
  };
}

export interface AddKeyDialogProps {
  readonly target: AddKeyTarget | null;
  readonly workspaceId: string;
  readonly workspaceName: string;
  /** Existing Workspace credentials so matching saved keys can be picked directly. */
  readonly credentials?: readonly Credential[];
  /** `manage_secrets`: may add a key to the Workspace. */
  readonly canManage: boolean;
  /** Binds the chosen or saved key to the engine (`selectCredential`). */
  readonly onSaved: (target: AddKeyTarget, saved: Credential) => Promise<void>;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Add key (§7.4): lets the user pick an already-configured Workspace key for
 * this provider, or add a new one without leaving the page. Without
 * `manage_secrets` and with no matching saved key, it says who can add one.
 */
export function AddKeyDialog({
  target,
  workspaceId,
  workspaceName,
  credentials = [],
  canManage,
  onSaved,
  onOpenChange,
}: AddKeyDialogProps) {
  const [copied, setCopied] = React.useState(false);
  const [creating, setCreating] = React.useState(false);
  const [selectingId, setSelectingId] = React.useState<string | null>(null);

  const provider = target
    ? engineKeyProvider(target.spec, target.secretName)
    : null;
  const matching = React.useMemo(
    () =>
      provider
        ? credentials.filter(
            (candidate) => candidate.provider_kind === provider.kind,
          )
        : [],
    [credentials, provider],
  );
  const showPicker = target !== null && matching.length > 0 && !creating;
  const providerName = provider
    ? providerDisplayName(provider.kind)
    : (target?.engineTitle ?? "");
  const request = t("key.ownerOnly", {
    workspace: workspaceName,
    provider: providerName,
  });

  const handleClose = (open: boolean) => {
    if (!open) {
      setCopied(false);
      setCreating(false);
      setSelectingId(null);
    }
    onOpenChange(open);
  };

  return (
    <Dialog open={target !== null} onOpenChange={handleClose}>
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>
            {showPicker
              ? t("key.choose.title", { provider: providerName })
              : t("key.add.title", { provider: providerName })}
          </DialogTitle>
          {target && (showPicker || canManage) ? (
            <DialogDescription>
              {showPicker
                ? t("key.choose.description", { engine: target.engineTitle })
                : t("key.add.description", { engine: target.engineTitle })}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogBody>
          {showPicker && target ? (
            <div {...stylex.props(s.form)}>
              <div {...stylex.props(localStyles.list)}>
                {matching.map((credential) => {
                  const preset = inferPreset(
                    credential.provider_kind,
                    credential.base_url,
                  );
                  const host = credentialHost(credential.base_url);
                  const meta = [host ?? preset.name, credential.key_hint]
                    .filter((part): part is string => Boolean(part))
                    .join("  ");
                  const busy = selectingId !== null;
                  return (
                    <button
                      key={credential.id}
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        setSelectingId(credential.id);
                        void onSaved(target, credential)
                          .then(() => handleClose(false))
                          .finally(() => setSelectingId(null));
                      }}
                      {...stylex.props(localStyles.credRow, phoneTouch.on)}
                    >
                      <ProviderIcon name={preset.icon} size="sm" />
                      <span {...stylex.props(localStyles.credCopy)}>
                        <span {...stylex.props(localStyles.credName)}>
                          {credential.label}
                        </span>
                        <span {...stylex.props(localStyles.credMeta)}>
                          {meta}
                        </span>
                      </span>
                      <span {...stylex.props(localStyles.credAction)}>
                        {t("key.choose.use")}
                      </span>
                    </button>
                  );
                })}
              </div>
              <div {...stylex.props(localStyles.footer)}>
                <Button
                  variant="secondary"
                  xstyle={phoneTouch.on}
                  onClick={() => handleClose(false)}
                >
                  {t("key.add.cancel")}
                </Button>
                {canManage ? (
                  <Button
                    variant="secondary"
                    xstyle={phoneTouch.on}
                    onClick={() => setCreating(true)}
                  >
                    <Plus size={13} aria-hidden="true" />
                    {t("key.choose.addNew")}
                  </Button>
                ) : null}
              </div>
            </div>
          ) : target && canManage && provider ? (
            <CredentialForm
              workspaceId={workspaceId}
              providers={[provider]}
              layout="stack"
              startOpen
              onCancel={() => {
                if (matching.length > 0) setCreating(false);
                else handleClose(false);
              }}
              onSaved={async (saved) => {
                await onSaved(target, saved);
                handleClose(false);
              }}
            />
          ) : (
            <div {...stylex.props(s.form)}>
              <p {...stylex.props(s.message)}>{request}</p>
              <div {...stylex.props(s.actions)}>
                <Button
                  variant="secondary"
                  xstyle={phoneTouch.on}
                  onClick={() => handleClose(false)}
                >
                  {t("key.add.cancel")}
                </Button>
                <Button
                  variant="primary"
                  xstyle={phoneTouch.on}
                  onClick={() => {
                    void navigator.clipboard
                      ?.writeText(request)
                      .then(() => setCopied(true))
                      .catch(() => undefined);
                  }}
                >
                  {copied
                    ? t("key.ownerOnlyCopied")
                    : t("failure.action.copyRequest")}
                </Button>
              </div>
            </div>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
