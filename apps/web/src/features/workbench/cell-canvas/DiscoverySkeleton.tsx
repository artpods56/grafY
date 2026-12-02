import { tokens } from "@/lib/stylex/tokens.stylex";
import { CELL_SIZE, type CellRect, type WorldPoint } from "./cell-model";

export function DiscoverySkeleton({
  rect,
  socket: _socket,
  radius,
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
    <svg
      aria-hidden="true"
      data-discovery-skeleton={blocked ? "blocked" : "free"}
      width={width}
      height={height}
      style={{
        position: "absolute",
        left,
        top,
        overflow: "visible",
        pointerEvents: "none",
        color: blocked ? tokens.colorDanger : tokens.colorSubtle,
      }}
    >
      <rect
        x={1}
        y={1}
        width={width - 2}
        height={height - 2}
        rx={radius}
        fill={tokens.colorSurface}
        fillOpacity={0.5}
        stroke="currentColor"
        strokeDasharray="6 5"
        strokeWidth={1.5}
      />
      {blocked && (
        <text
          x="50%"
          y="50%"
          textAnchor="middle"
          fill="currentColor"
          fontSize={13}
        >
          No space
        </text>
      )}
    </svg>
  );
}
