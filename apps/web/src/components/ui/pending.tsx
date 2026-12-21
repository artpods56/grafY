"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { LoaderCircle } from "lucide-react";

const styles = stylex.create({
  spinner: {
    animationName: {
      default: "grafy-spin",
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "900ms",
    animationTimingFunction: "linear",
    animationIterationCount: "infinite",
  },
  label: {
    display: "inline-grid",
    alignItems: "center",
    justifyItems: "center",
    whiteSpace: "nowrap",
    "::before": {
      content: "attr(data-alternate)",
      visibility: "hidden",
      gridArea: "1 / 1",
    },
  },
  current: { gridArea: "1 / 1" },
  action: { display: "inline-flex", alignItems: "center", gap: 4 },
  icon: { display: "inline-flex", width: 12 },
});

/** Keep the action usable immediately. Only the decorative icon waits. */
export function DelayedSpinner({
  pending,
  size = 12,
  idle = null,
}: {
  pending: boolean;
  size?: number;
  idle?: React.ReactNode;
}) {
  const [shownAt, setShownAt] = React.useState<number | null>(null);
  React.useEffect(() => {
    if (pending === (shownAt !== null)) return;
    const delay =
      shownAt === null ? 300 : Math.max(0, 500 - (Date.now() - shownAt));
    const timer = window.setTimeout(
      () => setShownAt(pending ? Date.now() : null),
      delay,
    );
    return () => window.clearTimeout(timer);
  }, [pending, shownAt]);
  return shownAt !== null ? (
    <LoaderCircle
      aria-hidden="true"
      size={size}
      {...stylex.props(styles.spinner)}
    />
  ) : (
    idle
  );
}

/** Size both labels in one grid cell. Only the current one is readable. */
export function StableLabel({
  label,
  alternate,
}: {
  label: string;
  alternate: string;
}) {
  return (
    <span data-alternate={alternate} {...stylex.props(styles.label)}>
      <span {...stylex.props(styles.current)}>{label}</span>
    </span>
  );
}

export function PendingLabel({
  pending,
  label,
  busy,
}: {
  pending: boolean;
  label: string;
  busy: string;
}) {
  return (
    <span {...stylex.props(styles.action)}>
      <span {...stylex.props(styles.icon)}>
        <DelayedSpinner pending={pending} />
      </span>
      <StableLabel
        label={pending ? busy : label}
        alternate={pending ? label : busy}
      />
    </span>
  );
}
