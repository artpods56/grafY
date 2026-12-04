import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { StepChip } from "./steps-model";

const spin = stylex.keyframes({
  from: { transform: "rotate(0deg)" },
  to: { transform: "rotate(360deg)" },
});

const s = stylex.create({
  chip: {
    flexShrink: 0,
    height: "20px",
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    paddingInline: "7px",
    borderRadius: "999px",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    lineHeight: 1,
    whiteSpace: "nowrap",
    color: tokens.colorText,
  },
  dot: {
    width: "6px",
    height: "6px",
    borderRadius: "50%",
    boxSizing: "border-box",
  },
  upToDate: { backgroundColor: tokens.colorSuccessSoft },
  upToDateDot: { backgroundColor: tokens.colorSuccess },
  outOfDate: { backgroundColor: tokens.colorWarningSoft },
  outOfDateDot: { backgroundColor: tokens.colorWarning },
  notRun: { color: tokens.colorMuted },
  notRunDot: {
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: tokens.colorSubtle,
  },
  waiting: { backgroundColor: tokens.colorInfoSoft },
  waitingDot: { backgroundColor: tokens.colorInfo },
  working: { backgroundColor: tokens.colorInfoSoft },
  workingDot: {
    width: "8px",
    height: "8px",
    borderWidth: "1.5px",
    borderStyle: "solid",
    borderColor: tokens.colorInfo,
    borderTopColor: "transparent",
    animationName: spin,
    animationDuration: "900ms",
    animationIterationCount: "infinite",
    animationTimingFunction: "linear",
    "@media (prefers-reduced-motion: reduce)": { animationName: "none" },
  },
  failed: { backgroundColor: tokens.colorDangerHover },
  failedDot: { backgroundColor: tokens.colorDanger },
  loading: { color: tokens.colorSubtle },
});

const LABEL = {
  upToDate: () => t("status.upToDate"),
  outOfDate: () => t("status.outOfDate"),
  notRun: () => t("status.notRun"),
  waiting: () => t("status.waiting"),
  working: () => t("status.working"),
  failed: () => t("status.failed"),
  loading: () => t("steps.chip.loading"),
} as const satisfies Record<StepChip, () => string>;

const CHIP = {
  upToDate: [s.upToDate, s.upToDateDot],
  outOfDate: [s.outOfDate, s.outOfDateDot],
  notRun: [s.notRun, s.notRunDot],
  waiting: [s.waiting, s.waitingDot],
  working: [s.working, s.workingDot],
  failed: [s.failed, s.failedDot],
  loading: [s.loading, null],
} as const;

/**
 * A step's state as a 20px pill (§10.5): a 6px dot and a word, so colour is
 * never the only signal.
 */
export function StatusChip({
  chip,
  label,
}: {
  readonly chip: StepChip;
  /** Other words for the same state ("Processed" in the Files panel). */
  readonly label?: string;
}) {
  const [fill, dot] = CHIP[chip];
  return (
    <span data-status-chip={chip} {...stylex.props(s.chip, fill)}>
      {dot ? <span aria-hidden="true" {...stylex.props(s.dot, dot)} /> : null}
      {label ?? LABEL[chip]()}
    </span>
  );
}
