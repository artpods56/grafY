"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Ban,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  ShieldAlert,
  TriangleAlert,
} from "lucide-react";

import type { CredentialVerificationStatus } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  credentialStatusDescription,
  credentialStatusLabel,
  credentialStatusTone,
  type CredentialTone,
} from "./credential-display";

const badge = stylex.create({
  root: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "3px",
    boxSizing: "border-box",
    height: "20px",
    paddingInline: "7px",
    borderRadius: "9999px",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    lineHeight: 1,
    whiteSpace: "nowrap",
  },
  success: {
    backgroundColor: `color-mix(in oklab, ${tokens.colorSuccess} 14%, transparent)`,
    color: tokens.colorSuccess,
  },
  warning: {
    backgroundColor: tokens.colorWarningSoft,
    color: tokens.colorWarning,
  },
  danger: {
    backgroundColor: `color-mix(in oklab, ${tokens.colorDanger} 14%, transparent)`,
    color: tokens.colorDanger,
  },
  neutral: {
    backgroundColor: tokens.colorHover,
    color: tokens.colorMuted,
  },
  /** A scope or provider: an outline, so it never reads as a status. */
  outline: {
    backgroundColor: "transparent",
    color: tokens.colorMuted,
    boxShadow: `inset 0 0 0 1px ${tokens.colorBorder}`,
  },
});

export type BadgeTone = CredentialTone | "outline";

/** A small pill: a status in a tone, or an outlined scope or provider. */
export function CredentialBadge({
  tone,
  icon,
  title,
  children,
  ...data
}: {
  tone: BadgeTone;
  icon?: React.ReactNode;
  title?: string;
  children: React.ReactNode;
} & { [key: `data-${string}`]: string | undefined }) {
  return (
    <span title={title} {...data} {...stylex.props(badge.root, badge[tone])}>
      {icon}
      {children}
    </span>
  );
}

const STATUS_ICON: Record<CredentialVerificationStatus, typeof CircleCheck> = {
  valid: CircleCheck,
  invalid: ShieldAlert,
  egress_blocked: Ban,
  unreachable: TriangleAlert,
  unverified: CircleDashed,
  unsupported: CircleHelp,
};

/** A verification result as a toned badge, with its meaning as a tooltip. */
export function VerificationBadge({
  status,
}: {
  status: CredentialVerificationStatus;
}) {
  const Icon = STATUS_ICON[status];
  return (
    <CredentialBadge
      tone={credentialStatusTone(status)}
      title={credentialStatusDescription[status]}
      data-verification={status}
      icon={<Icon size={11} aria-hidden="true" />}
    >
      {credentialStatusLabel[status]}
    </CredentialBadge>
  );
}

const mark = stylex.create({
  root: {
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    whiteSpace: "nowrap",
  },
  /** A small dot in the status colour, inside a faint ring of the same. */
  dot: {
    flexShrink: 0,
    width: "7px",
    height: "7px",
    borderRadius: "9999px",
    backgroundColor: "currentColor",
    boxShadow: "0 0 0 2.5px color-mix(in srgb, currentColor 18%, transparent)",
  },
  /** Nothing known yet: an open ring. */
  open: {
    backgroundColor: "transparent",
    boxShadow: "inset 0 0 0 1.5px currentColor",
  },
  word: { color: tokens.colorMuted },
  success: { color: tokens.colorSuccess },
  warning: { color: tokens.colorWarning },
  danger: { color: tokens.colorDanger },
  neutral: { color: tokens.colorSubtle },
});

/**
 * A verification result as a toned dot. Bare in a dense row, where its tooltip
 * names it; `labelled` writes the word beside it.
 */
export function VerificationDot({
  status,
  labelled = false,
}: {
  status: CredentialVerificationStatus;
  labelled?: boolean;
}) {
  const tone = credentialStatusTone(status);
  const words = `${credentialStatusLabel[status]}: ${credentialStatusDescription[status]}`;
  return (
    <span
      role="img"
      aria-label={credentialStatusLabel[status]}
      title={words}
      data-verification-dot={status}
      {...stylex.props(mark.root, mark[tone])}
    >
      <span
        aria-hidden="true"
        {...stylex.props(mark.dot, tone === "neutral" && mark.open)}
      />
      {labelled ? (
        <span {...stylex.props(mark.word)}>
          {credentialStatusLabel[status]}
        </span>
      ) : null}
    </span>
  );
}

const callout = stylex.create({
  root: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "start",
    columnGap: "6px",
    margin: 0,
    padding: "8px 10px",
    borderRadius: tokens.radiusMd,
    borderWidth: "1px",
    borderStyle: "solid",
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.4,
  },
  icon: { marginTop: "1px" },
  title: { fontWeight: 600 },
  body: { minWidth: 0, display: "grid", gap: "2px" },
  message: { color: tokens.colorText, overflowWrap: "anywhere" },
  success: {
    borderColor: `color-mix(in oklab, ${tokens.colorSuccess} 30%, transparent)`,
    backgroundColor: `color-mix(in oklab, ${tokens.colorSuccess} 8%, transparent)`,
    color: tokens.colorSuccess,
  },
  warning: {
    borderColor: `color-mix(in oklab, ${tokens.colorWarning} 30%, transparent)`,
    backgroundColor: tokens.colorWarningSoft,
    color: tokens.colorWarning,
  },
  danger: {
    borderColor: `color-mix(in oklab, ${tokens.colorDanger} 30%, transparent)`,
    backgroundColor: `color-mix(in oklab, ${tokens.colorDanger} 8%, transparent)`,
    color: tokens.colorDanger,
  },
  neutral: {
    borderColor: tokens.colorBorder,
    backgroundColor: tokens.colorHover,
    color: tokens.colorMuted,
  },
});

const TONE_ICON: Record<CredentialTone, typeof CircleCheck> = {
  success: CircleCheck,
  warning: TriangleAlert,
  danger: ShieldAlert,
  neutral: CircleHelp,
};

/**
 * One verification outcome, spelled out: its title, then what the provider
 * said on the line below.
 * A danger or warning outcome is announced as an alert.
 */
export function CredentialCallout({
  tone,
  title,
  children,
}: {
  tone: CredentialTone;
  title: string;
  children?: React.ReactNode;
}) {
  const Icon = TONE_ICON[tone];
  return (
    <p
      role={tone === "danger" || tone === "warning" ? "alert" : "status"}
      data-credential-callout={tone}
      {...stylex.props(callout.root, callout[tone])}
    >
      <Icon size={13} aria-hidden="true" {...stylex.props(callout.icon)} />
      <span {...stylex.props(callout.body)}>
        <span {...stylex.props(callout.title)}>{title}</span>
        {children != null && children !== "" ? (
          <span {...stylex.props(callout.message)}>{children}</span>
        ) : null}
      </span>
    </p>
  );
}
