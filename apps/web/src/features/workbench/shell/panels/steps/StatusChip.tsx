import * as stylex from "@stylexjs/stylex";

import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { FlowMark } from "../flow/FlowMark";
import type { StepChip } from "./steps-model";

const s = stylex.create({
  working: {
    backgroundColor: tokens.colorInfoSoft,
    outlineColor: tokens.colorInfoSoft,
  },
  chip: {
    backgroundColor: tokens.colorBg,
    borderRadius: "999px",
    outline: `3px solid ${tokens.colorBg}`,
    boxShadow: `inset 0 1px 2px ${tokens.colorDivider},0 1px 0 ${tokens.colorSurface}`,

    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
    lineHeight: 1.2,
    whiteSpace: "nowrap",
    color: tokens.colorText,
    fontVariantNumeric: "tabular-nums",
  },
  muted: { color: tokens.colorMuted },
  subtle: { color: tokens.colorSubtle },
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

/**
 * Compact step status readout: optional `FlowMark` plus plain high-contrast
 * text. When the row's spine gutter already renders the `FlowMark`, pass
 * `showMark={false}` so the status column aligns cleanly without doubling marks.
 */
export function StatusChip({
  chip,
  label,
  showMark = true,
}: {
  readonly chip: StepChip;
  /** Other words for the same state ("Processed" in the Files panel). */
  readonly label?: string;
  readonly showMark?: boolean;
}) {
  const toneStyle =
    chip === "notRun" ? s.muted : chip === "loading" ? s.subtle : null;
  return (
    <span
      data-status-chip={chip}
      {...stylex.props(s.chip, toneStyle, chip === "working" && s.working)}
    >
      {showMark ? <FlowMark state={chip} /> : null}
      {label ?? LABEL[chip]()}
    </span>
  );
}
