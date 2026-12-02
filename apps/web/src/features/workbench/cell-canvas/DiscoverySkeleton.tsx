import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

import type { CellRect, WorldPoint } from "./cell-model";
import { CellLandingOutline } from "./CellGlassOverlays";

const s = stylex.create({
  root: {
    pointerEvents: "none",
  },
  blockedLabel: {
    padding: "3px 10px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorSurface,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: `color-mix(in srgb, ${tokens.colorDanger} 45%, transparent)`,
    boxShadow: tokens.shadowNode,
    color: tokens.colorDanger,
    fontSize: "11px",
    fontWeight: 600,
    lineHeight: 1.2,
    userSelect: "none",
  },
});

/**
 * The wire-drop footprint: the same animated dotted landing outline the
 * canvas shows while a card is dragged, danger-tinted with a No space label
 * when overlapping an existing card.
 */
export function DiscoverySkeleton({
  rect,
  socket: _socket,
  radius: _radius,
  blocked = false,
}: {
  rect: CellRect;
  socket: WorldPoint;
  radius: number;
  blocked?: boolean;
}) {
  return (
    <div
      aria-hidden="true"
      data-discovery-skeleton={blocked ? "blocked" : "free"}
      {...stylex.props(s.root)}
    >
      <CellLandingOutline
        cardId="discovery"
        bounds={rect}
        exiting={false}
        color={blocked ? tokens.colorDanger : undefined}
      >
        {blocked && <span {...stylex.props(s.blockedLabel)}>No space</span>}
      </CellLandingOutline>
    </div>
  );
}
