import { tokens } from "@/lib/stylex/tokens.stylex";

import { CELL_SIZE, type CellRect, type WorldPoint } from "./cell-model";
import { CellLandingOutline } from "./CellGlassOverlays";

/**
 * The wire-drop footprint: the same animated dotted landing outline the
 * canvas shows while a card is dragged, tinted by the discovery pipe.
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
  const left = rect.col * CELL_SIZE,
    top = rect.row * CELL_SIZE;
  const width = rect.widthCells * CELL_SIZE,
    height = rect.heightCells * CELL_SIZE;
  return (
    <div
      aria-hidden="true"
      data-discovery-skeleton={blocked ? "blocked" : "free"}
      style={{ pointerEvents: "none" }}
    >
      <CellLandingOutline
        cardId="discovery"
        bounds={rect}
        exiting={false}
        color={blocked ? tokens.colorDanger : undefined}
      />
      {blocked && (
        <div
          style={{
            position: "absolute",
            left,
            top,
            width,
            height,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: tokens.colorDanger,
            fontSize: 13,
          }}
        >
          No space
        </div>
      )}
    </div>
  );
}
