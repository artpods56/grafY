"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { BookOpenCheck } from "lucide-react";

import { Button } from "@/components/ui/button";
import { phoneTouch } from "@/components/ui/touch-target";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { ReviewAct } from "./review-view";

const s = stylex.create({
  empty: {
    display: "grid",
    placeItems: "center",
    alignContent: "center",
    gap: tokens.space3,
    height: "100%",
    paddingInline: tokens.space4,
    textAlign: "center",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeBase,
  },
  icon: { color: tokens.colorSubtle },
});

/**
 * Review with nothing to read (§8.1, §8.7): "Nothing to review yet. Run a
 * step first." [Run], or "This step hasn't made anything yet." [Run {step}].
 */
export function ReviewEmptyState({
  text,
  action,
}: {
  text: string;
  action?: ReviewAct;
}) {
  return (
    <div role="status" data-review-empty="" {...stylex.props(s.empty)}>
      <BookOpenCheck size={28} aria-hidden="true" {...stylex.props(s.icon)} />
      <p>{text}</p>
      {action ? (
        <Button
          variant="primary"
          size="md"
          xstyle={phoneTouch.rail}
          onClick={action.onClick}
        >
          {action.label}
        </Button>
      ) : null}
    </div>
  );
}
