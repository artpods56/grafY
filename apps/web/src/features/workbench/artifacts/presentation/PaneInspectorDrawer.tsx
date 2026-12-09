"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { X } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { PaneInspectorModel } from "./chrome-types";

/** The drawer slides in over the body's inline end when it opens. */
const slideIn = stylex.keyframes({
  from: { transform: "translateX(100%)" },
  to: { transform: "none" },
});

export const s = stylex.create({
  drawer: {
    // Over the body, not beside it: the map or table being inspected keeps
    // its size, instead of being squeezed by the drawer.
    position: "absolute",
    insetBlock: 0,
    insetInlineEnd: 0,
    zIndex: layers.dockedPanel,
    display: "grid",
    gridTemplateRows: "36px minmax(0, 1fr)",
    width: "min(300px, 42%)",
    minWidth: 0,
    minHeight: 0,
    backgroundColor: tokens.colorSurface,
    borderLeftWidth: 1,
    borderLeftStyle: "solid",
    borderLeftColor: tokens.colorDivider,
    boxShadow: tokens.shadowNodeRaised,
    animationName: slideIn,
    animationDuration: {
      default: "160ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    animationTimingFunction: "ease-out",
  },
  head: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
    paddingInlineStart: tokens.space3,
    paddingInlineEnd: 6,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  title: {
    flex: "1 1 auto",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    lineHeight: tokens.lineHeightTight,
    color: tokens.colorTextEmphasis,
  },
  action: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  body: {
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    padding: tokens.space3,
    fontSize: tokens.fontSizeSm,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorText,
  },
});

/**
 * The inspector drawer, sliding over the pane workspace's inline end: the body
 * it inspects (a map, a table) keeps its size underneath it. Its body scrolls on
 * its own, so a long reading never pushes the header or the close button out of
 * reach.
 */
export function PaneInspectorDrawer({
  inspector,
  onKeyDown,
}: {
  inspector: PaneInspectorModel;
  onKeyDown?: React.KeyboardEventHandler<HTMLElement>;
}) {
  return (
    <aside
      role="complementary"
      aria-label={inspector.title}
      data-pane-slot="inspector"
      onKeyDown={onKeyDown}
      {...stylex.props(s.drawer)}
    >
      <div {...stylex.props(s.head)}>
        <span title={inspector.title} {...stylex.props(s.title)}>
          {inspector.title}
        </span>
        <div {...stylex.props(s.action)}>
          {inspector.headerAction}
          <IconButton
            label={t("app.dialog.close")}
            size="xs"
            onClick={inspector.onClose}
          >
            <X size={14} aria-hidden="true" />
          </IconButton>
        </div>
      </div>
      <div {...stylex.props(s.body)}>{inspector.body}</div>
    </aside>
  );
}
