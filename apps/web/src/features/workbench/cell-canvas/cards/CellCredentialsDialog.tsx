"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { KeyRound } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { nodeCredentialTone } from "@/features/credentials/credential-display";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { CellVaultCredential } from "./CellVaultCredential";
import type { CellSecretInputSpec } from "../cell-contracts";

/**
 * A node's provider credentials, behind one key button in its card's header.
 *
 * It is a dialog and not a popover on purpose. A popover anchored to a card is
 * drawn at one scale and sits on a surface drawn at another: the canvas layer
 * carries `scale(zoom)` (`CellCanvas.tsx`), so an anchored plate reads as a
 * shrunken piece of the card at 200% and as a billboard wider than its node at
 * fit zoom. The dialog looks the same at every zoom.
 *
 * The button's dot still carries the worst state among the keys, so a card that
 * needs one says so at rest.
 */

const s = stylex.create({
  owner: { display: "inline-flex" },
  trigger: { position: "relative" },
  dot: {
    position: "absolute",
    top: "2px",
    right: "2px",
    width: "5px",
    height: "5px",
    borderRadius: "9999px",
    boxShadow: `0 0 0 1.5px ${tokens.colorSurface}`,
    pointerEvents: "none",
  },
  dotConfigured: { backgroundColor: tokens.colorSuccess },
  dotNeeded: { backgroundColor: tokens.colorWarning },
  dotError: { backgroundColor: tokens.colorDanger },
  dotPending: { backgroundColor: tokens.colorSubtle },
  inputs: { display: "grid", gap: "16px" },
  /** Each vault key after the first starts under a hairline. */
  vaultSlot: {
    paddingTop: {
      default: "16px",
      ":first-child": "0px",
    },
    borderTopWidth: { default: "1px", ":first-child": "0px" },
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  inputHeader: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
  },
  inputTitle: {
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
    textOverflow: "ellipsis",
    textTransform: "capitalize",
    whiteSpace: "nowrap",
  },
  /** A key's state, said in words after a dot of its tone: never a pill. */
  status: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  statusDot: {
    width: "7px",
    height: "7px",
    borderRadius: "9999px",
  },
  hint: {
    minWidth: 0,
    margin: 0,
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.45,
  },
  hintError: { color: tokens.colorDanger },
});

type CredentialsTone = "configured" | "needed" | "error" | "pending";

type BadgeTone = CredentialsTone;

/** What one key's badge says, and in which tone. */
export function secretInputBadge(input: CellSecretInputSpec): {
  label: string;
  tone: BadgeTone;
} {
  if (input.state === "stale") return { label: "Out of date", tone: "needed" };
  if (!input.ready) return { label: "Save node first", tone: "needed" };
  if (
    input.vault &&
    (input.state === "configured" || input.state === "unconfigured")
  ) {
    return vaultBadge(input.vault.status);
  }
  switch (input.state) {
    case "configured":
      return { label: "Configured", tone: "configured" };
    case "unconfigured":
      return { label: "Not set", tone: "needed" };
    case "loading":
      return { label: "Checking…", tone: "pending" };
    case "error":
      return { label: "Error", tone: "error" };
    case "unknown":
      return { label: "Unavailable", tone: "pending" };
  }
}

/**
 * A vault key's badge follows the key that runs the node, not only whether one
 * is set: a key the provider refused or a workspace key that is gone is an error,
 * one that could not be reached needs attention.
 */
function vaultBadge(
  status: NonNullable<CellSecretInputSpec["vault"]>["status"],
): {
  label: string;
  tone: BadgeTone;
} {
  const tone = nodeCredentialTone(status);
  if (status.shared_credential_missing) {
    return { label: "Key removed", tone };
  }
  switch (status.effective_verification_status) {
    case "invalid":
      return { label: "Key invalid", tone };
    case "egress_blocked":
      return { label: "Blocked", tone };
    case "unreachable":
      if (status.configured) return { label: "Unreachable", tone };
  }
  if (tone === "needed") return { label: "Not set", tone };
  return {
    label:
      status.effective_verification_status === "valid"
        ? "Verified"
        : "Configured",
    tone,
  };
}

/** The worst state wins: one key that needs attention is the card's state. */
export function credentialsTone(
  inputs: readonly CellSecretInputSpec[],
): CredentialsTone {
  const tones = inputs.map((input) => secretInputBadge(input).tone);
  if (tones.includes("error")) return "error";
  if (tones.includes("needed")) return "needed";
  if (tones.length > 0 && tones.every((tone) => tone === "configured")) {
    return "configured";
  }
  return "pending";
}

const TONE_WORDS: Record<CredentialsTone, string> = {
  configured: "configured",
  needed: "needs attention",
  error: "key error",
  pending: "status unavailable",
};

const DOT_STYLE = {
  configured: s.dotConfigured,
  needed: s.dotNeeded,
  error: s.dotError,
  pending: s.dotPending,
} as const;

/**
 * The dialog's title: what it holds. The node it belongs to is the quiet line
 * under it, so the person knows which card they opened; which providers a key
 * can come from is said where one is added, not over a list of keys.
 */
export function credentialsTitle(
  inputs: readonly CellSecretInputSpec[],
): string {
  return inputs.length > 1 ? "Provider keys" : "Provider key";
}

/** The dialog's contents, apart from its frame, so a spike can draw them. */
export function CellCredentialsBody({
  inputs,
}: {
  inputs: readonly CellSecretInputSpec[];
}) {
  return (
    <div {...stylex.props(s.inputs)}>
      {inputs.map((input) => {
        const badge = secretInputBadge(input);
        return (
          <div
            key={`${input.name}:${input.revision}`}
            {...stylex.props(s.vaultSlot)}
          >
            {input.vault ? (
              <CellVaultCredential input={input} heading={inputs.length > 1} />
            ) : (
              <>
                <div {...stylex.props(s.inputHeader)}>
                  <span {...stylex.props(s.inputTitle)}>{input.title}</span>
                  <span role="status" {...stylex.props(s.status)}>
                    <span
                      aria-hidden="true"
                      {...stylex.props(s.statusDot, DOT_STYLE[badge.tone])}
                    />
                    {badge.label}
                  </span>
                </div>
                {input.message && (
                  <p
                    {...stylex.props(
                      s.hint,
                      input.state === "error" && s.hintError,
                    )}
                  >
                    {input.message}
                  </p>
                )}
              </>
            )}
          </div>
        );
      })}
    </div>
  );
}

const stopPointer = (event: React.PointerEvent) => event.stopPropagation();

export function CellCredentialsDialog({
  cardId,
  cardTitle,
  inputs,
  defaultOpen = false,
}: {
  cardId: string;
  cardTitle: string;
  inputs: readonly CellSecretInputSpec[];
  /** For a card rendered on its own, e.g. a test or a sandbox spike. */
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = React.useState(defaultOpen);
  if (inputs.length === 0) return null;
  const tone = credentialsTone(inputs);
  const name = `Credentials for ${cardTitle}`;

  return (
    <span onPointerDown={stopPointer} {...stylex.props(s.owner)}>
      <IconButton
        size="2xs"
        variant="ghost"
        label={`${name}: ${TONE_WORDS[tone]}`}
        title={`Credentials — ${TONE_WORDS[tone]}`}
        xstyle={s.trigger}
        data-credentials-trigger={tone}
        aria-haspopup="dialog"
        aria-expanded={open}
        onPointerDown={stopPointer}
        onClick={() => setOpen(true)}
      >
        <KeyRound size={11} aria-hidden="true" />
        <span aria-hidden="true" {...stylex.props(s.dot, DOT_STYLE[tone])} />
      </IconButton>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          size="form"
          data-credentials-dialog={cardId}
          // The popup is portalled out of the card's DOM but not out of its
          // React tree, so a press here would still reach the card's drag.
          onPointerDown={stopPointer}
        >
          <DialogHeader>
            <DialogTitle>{credentialsTitle(inputs)}</DialogTitle>
            <DialogDescription>{cardTitle}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <CellCredentialsBody inputs={inputs} />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </span>
  );
}
