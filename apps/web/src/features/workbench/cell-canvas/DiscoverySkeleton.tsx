import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

import { cellCardMarks, styled } from "./cards/CellOperatorCard";
import {
  cardPlateCornerRadius,
  cardPlateFill,
  type CellGlassLook,
} from "./cell-glass-stage";
import {
  CARD_HEADER_HEIGHT,
  CARD_HEADER_TOP,
  CARD_PLATE_BOTTOM_INSET,
  CARD_PLATE_INSET_X,
  CARD_PLATE_TOP,
  CELL_SIZE,
  type CellRect,
  type WorldPoint,
} from "./cell-model";
import { skeletonSocket, type DiscoveryDirection } from "./discovery-slot";
import { PunchedPortSocket } from "./punched-port";

// A soft band of light crosses the plate, then rests before the next pass.
const sweep = stylex.keyframes({
  "0%": { transform: "translateX(-100%)" },
  "55%": { transform: "translateX(250%)" },
  "100%": { transform: "translateX(250%)" },
});

const s = stylex.create({
  root: { pointerEvents: "none" },
  card: { position: "absolute", top: 0, left: 0, pointerEvents: "none" },
  header: { boxSizing: "border-box" },
  plate: { pointerEvents: "none" },
  shine: {
    position: "absolute",
    top: 0,
    bottom: 0,
    left: 0,
    width: "45%",
    backgroundImage: `linear-gradient(100deg, transparent 0%, color-mix(in srgb, ${tokens.colorAccent} 9%, transparent) 50%, transparent 100%)`,
    animationName: {
      default: sweep,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: "1.8s",
    animationTimingFunction: "cubic-bezier(0.45, 0, 0.25, 1)",
    animationIterationCount: "infinite",
    opacity: { default: 1, "@media (prefers-reduced-motion: reduce)": 0 },
  },
  socket: {
    position: "absolute",
    transform: "translate(-50%, -50%)",
    pointerEvents: "none",
  },
});

/**
 * The card a wire drop will become, before anyone has said which node: a real
 * card's header and plate, empty, with a shine crossing it. With punched wells
 * the wire ends in the plate's own well, as on a real card; otherwise the port
 * sits in the gutter, where the wire's connector hangs. The header is where
 * discovery docks its search.
 */
export function DiscoverySkeleton({
  rect,
  offset,
  direction,
  look,
  port,
}: {
  /** The cell the card lands in. */
  rect: CellRect;
  /** How far the drawn card is from `rect` while it glides there. */
  offset?: WorldPoint;
  direction: DiscoveryDirection;
  look: Pick<
    CellGlassLook,
    "material" | "corners" | "well" | "cardFill" | "pipe"
  >;
  /** The ghost's port: the wire's colour and shape, and whether it runs in. */
  port: { color: string; sequence: boolean; connected: boolean };
}) {
  const width = rect.widthCells * CELL_SIZE;
  const height = rect.heightCells * CELL_SIZE;
  const x = rect.col * CELL_SIZE + (offset?.x ?? 0);
  const y = rect.row * CELL_SIZE + (offset?.y ?? 0);
  const liquid = look.material === "liquid";
  const punched = look.well === "punched";
  const socket = skeletonSocket(rect, direction, punched);
  return (
    <div
      aria-hidden="true"
      data-discovery-skeleton="true"
      {...stylex.props(s.root)}
    >
      <div
        {...styled(
          { width, height, transform: `translate3d(${x}px, ${y}px, 0)` },
          s.card,
        )}
      >
        <div
          {...styled(
            {
              marginTop: CARD_HEADER_TOP,
              height: CARD_HEADER_HEIGHT,
              marginBottom:
                CARD_PLATE_TOP - CARD_HEADER_TOP - CARD_HEADER_HEIGHT,
            },
            s.header,
          )}
        />
        <div
          {...styled(
            {
              height: height - CARD_PLATE_TOP - CARD_PLATE_BOTTOM_INSET,
              marginInline: CARD_PLATE_INSET_X,
              borderRadius: cardPlateCornerRadius(look.corners, look.well),
              backgroundColor: cardPlateFill(look.material, look.cardFill),
            },
            cellCardMarks.plate,
            liquid ? cellCardMarks.plateLiquid : cellCardMarks.plateFrost,
            cellCardMarks.plateActive,
            liquid
              ? cellCardMarks.liquidShadowActive
              : cellCardMarks.frostShadowActive,
            s.plate,
          )}
        >
          <span data-discovery-shine="true" {...stylex.props(s.shine)} />
        </div>
        {punched ? (
          <span
            data-discovery-socket="true"
            {...styled(
              {
                left: socket.x - rect.col * CELL_SIZE,
                top: socket.y - rect.row * CELL_SIZE,
              },
              s.socket,
            )}
          >
            <PunchedPortSocket
              side={direction === "downstream" ? "left" : "right"}
              color={port.color}
              sequence={port.sequence}
              connected={port.connected}
              hot={false}
              material={look.material}
              pipe={look.pipe}
            />
          </span>
        ) : null}
      </div>
    </div>
  );
}
