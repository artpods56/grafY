"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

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
import type { Credential, NodeSpec } from "@/lib/api";
import { t } from "@/lib/i18n";

import { frameDialogStyles as s } from "./dialogs.styles";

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
  /** `manage_secrets`: may add a key to the Workspace. */
  readonly canManage: boolean;
  /** Binds the saved key to the engine (`selectCredential`). */
  readonly onSaved: (target: AddKeyTarget, saved: Credential) => Promise<void>;
  readonly onOpenChange: (open: boolean) => void;
}

/**
 * Add key (§7.4): the Workspace key form; on save the key is bound to the
 * engine in place, without leaving the page. Without `manage_secrets` it
 * says who can add one, with a request to copy.
 */
export function AddKeyDialog({
  target,
  workspaceId,
  workspaceName,
  canManage,
  onSaved,
  onOpenChange,
}: AddKeyDialogProps) {
  const [copied, setCopied] = React.useState(false);
  const provider = target
    ? engineKeyProvider(target.spec, target.secretName)
    : null;
  const providerName = provider
    ? providerDisplayName(provider.kind)
    : (target?.engineTitle ?? "");
  const request = t("key.ownerOnly", {
    workspace: workspaceName,
    provider: providerName,
  });
  return (
    <Dialog
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) setCopied(false);
        onOpenChange(open);
      }}
    >
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>
            {t("key.add.title", { provider: providerName })}
          </DialogTitle>
          {target && canManage ? (
            <DialogDescription>
              {t("key.add.description", { engine: target.engineTitle })}
            </DialogDescription>
          ) : null}
        </DialogHeader>
        <DialogBody>
          {target && canManage && provider ? (
            <CredentialForm
              workspaceId={workspaceId}
              providers={[provider]}
              layout="stack"
              startOpen
              onCancel={() => onOpenChange(false)}
              onSaved={async (saved) => {
                await onSaved(target, saved);
                onOpenChange(false);
              }}
            />
          ) : (
            <div {...stylex.props(s.form)}>
              <p {...stylex.props(s.message)}>{request}</p>
              <div {...stylex.props(s.actions)}>
                <Button
                  variant="secondary"
                  xstyle={phoneTouch.on}
                  onClick={() => onOpenChange(false)}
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
