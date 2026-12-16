"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Bot } from "lucide-react";

import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PresencePerson } from "../../collaboration";

const s = stylex.create({
  avatar: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    boxSizing: "border-box",
    width: "32px",
    height: "32px",
    borderRadius: "50%",
    borderWidth: 2,
    borderStyle: "solid",
    borderColor: tokens.colorSurface,
    color: "white",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    lineHeight: 1,
    userSelect: "none",
  },
  /* The next avatar covers this one's end, so a stack reads left to right. */
  stacked: { marginInlineStart: { default: "-8px", ":first-child": 0 } },
  small: { width: "26px", height: "26px", fontSize: "10px" },
  more: {
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorText,
    fontVariantNumeric: "tabular-nums",
  },
});

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  const letters = words.length > 1 ? [words[0], words.at(-1)] : [words[0]];
  return letters
    .map((word) => word?.[0] ?? "")
    .join("")
    .toUpperCase()
    .slice(0, 2);
}

/**
 * A participant's round mark in their colour: a person's initials, or the
 * robot of an agent, which shares its owner's colour. The name is beside it or
 * on its control, so the mark itself is silent.
 */
export function ParticipantAvatar({
  person,
  stacked = false,
  small = false,
}: {
  person: Pick<PresencePerson, "kind" | "name" | "color">;
  stacked?: boolean;
  small?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      data-participant-kind={person.kind}
      {...stylex.props(s.avatar, small && s.small, stacked && s.stacked)}
      style={{ backgroundColor: person.color }}
    >
      {person.kind === "agent" ? (
        <Bot size={small ? 15 : 18} strokeWidth={2} />
      ) : (
        initials(person.name)
      )}
    </span>
  );
}

/** The last mark of a stack: how many more there are. */
export function MoreAvatar({
  children,
  small = false,
}: {
  children: React.ReactNode;
  small?: boolean;
}) {
  return (
    <span
      aria-hidden="true"
      {...stylex.props(s.avatar, small && s.small, s.stacked, s.more)}
    >
      {children}
    </span>
  );
}
