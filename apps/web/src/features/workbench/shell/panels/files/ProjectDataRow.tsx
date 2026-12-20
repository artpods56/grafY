"use client";

import type * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ArrowDownRight, ArrowUpLeft, Check, Clock3 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { FileChip } from "./project-files-model";

const s = stylex.create({
  row: {
    display: "grid",
    gridTemplateColumns: "32px minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: tokens.space2,
    minHeight: "44px",
    paddingInline: "6px",
    paddingBlock: tokens.space1,
    borderRadius: tokens.radiusSm,
    ":hover": { backgroundColor: tokens.colorHover },
    "@media (max-width: 620px)": {
      gridTemplateColumns: "44px minmax(0, 1fr) auto",
      columnGap: tokens.space1,
    },
  },
  leading: {
    display: "grid",
    placeItems: "center",
    color: tokens.colorMuted,
  },
  copy: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "1px",
    minWidth: 0,
  },
  main: {
    minWidth: 0,
    padding: 0,
    borderWidth: 0,
    gap: tokens.space2,
    justifyContent: "space-between",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    lineHeight: "18px",
    backgroundColor: "transparent",
  },
  name: {
    minWidth: 0,
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    overflowWrap: "anywhere",
    whiteSpace: "normal",
    textAlign: "start",
  },
  detail: {
    flexShrink: 0,
    maxWidth: "55%",
    overflow: "hidden",
    textOverflow: "ellipsis",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 400,
    fontVariantNumeric: "tabular-nums",
  },
  links: {
    minWidth: 0,
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
  },
  step: {
    flexShrink: 1,
    minWidth: 0,
    display: "flex",
    justifyContent: "flex-start",
    gap: "1px 6px",
    padding: 0,
    borderWidth: 0,
    fontSize: tokens.fontSizeXs,
    lineHeight: "16px",
    backgroundColor: "transparent",
    color: {
      default: tokens.colorMuted,
      ":hover:not(:disabled)": tokens.colorTextEmphasis,
    },
    textAlign: "start",
  },
  withNote: { flexWrap: "wrap" },
  relation: {
    minWidth: 0,
    maxWidth: "100%",
    display: "inline-flex",
    alignItems: "center",
    gap: tokens.space1,
  },
  direction: {
    flexShrink: 0,
    color: tokens.colorSubtle,
  },
  state: {
    display: "inline-flex",
    flexShrink: 0,
    maxWidth: "100%",
    alignItems: "center",
    gap: tokens.space1,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "normal",
  },
  failed: { color: tokens.colorDanger },
  working: { color: tokens.colorInfo },
  menu: {
    alignSelf: "center",
    opacity: {
      default: 1,
      "@media (hover: hover) and (pointer: fine)": {
        default: 0,
        ":focus-within": 1,
        [stylex.when.ancestor(":hover")]: 1,
        [stylex.when.ancestor(":focus-within")]: 1,
      },
    },
  },
});

export function StepStatus({ step }: { step: FileChip }) {
  if (step.state === "loading") return null;
  if (step.state === "processed" || step.state === "notProcessed") {
    const Icon = step.state === "processed" ? Check : Clock3;
    return (
      <span
        role="img"
        aria-label={step.label}
        title={step.label}
        {...stylex.props(s.state)}
      >
        <Icon size={11} aria-hidden="true" />
      </span>
    );
  }
  return (
    <span
      {...stylex.props(
        s.state,
        step.state === "failed" && s.failed,
        step.state === "working" && s.working,
      )}
    >
      {" "}
      {step.label}
    </span>
  );
}

/** The first line reveals the card. The second follows its producer or reader. */
export function ProjectDataRow({
  name,
  revealLabel,
  leading,
  detail,
  menu,
  step,
  onShow,
}: {
  name: string;
  revealLabel?: string;
  leading: React.ReactNode;
  detail?: string | null;
  menu?: React.ReactNode;
  step?:
    | {
        relation: "source" | "result";
        label: string;
        title: string;
        chip: FileChip;
        onClick: () => void;
        more?: React.ReactNode;
      }
    | undefined;
  onShow: () => void;
}) {
  const Arrow = step?.relation === "source" ? ArrowDownRight : ArrowUpLeft;
  const state = step?.chip.state;
  const withNote =
    state === "failed" || state === "outOfDate" || state === "working";
  return (
    <div {...stylex.props(s.row, stylex.defaultMarker())}>
      <div {...stylex.props(s.leading)}>{leading}</div>
      <div {...stylex.props(s.copy)}>
        <Button
          data-file-row-main=""
          variant="plain"
          size="text"
          title={name}
          aria-label={
            detail
              ? `${revealLabel ?? name} · ${detail}`
              : (revealLabel ?? name)
          }
          onClick={onShow}
          xstyle={[s.main, phoneTouch.on]}
        >
          <span {...stylex.props(s.name)}>{name}</span>
          {detail ? (
            <span title={detail} {...stylex.props(s.detail)}>
              {" "}
              {detail}
            </span>
          ) : null}
        </Button>
        {step ? (
          <div data-file-chip={step.chip.state} {...stylex.props(s.links)}>
            <Button
              variant="plain"
              size="text"
              title={step.title}
              aria-label={
                withNote ? `${step.label} · ${step.chip.label}` : step.label
              }
              aria-description={withNote ? undefined : step.chip.label}
              onClick={step.onClick}
              xstyle={[s.step, withNote && s.withNote, phoneTouch.on]}
            >
              <span {...stylex.props(s.relation)}>
                <Arrow
                  size={12}
                  aria-hidden="true"
                  {...stylex.props(s.direction)}
                />
                <span {...stylex.props(s.name)}>{step.title}</span>
              </span>
              <StepStatus step={step.chip} />
            </Button>
            {step.more}
          </div>
        ) : null}
      </div>
      {menu ? <div {...stylex.props(s.menu)}>{menu}</div> : null}
    </div>
  );
}
