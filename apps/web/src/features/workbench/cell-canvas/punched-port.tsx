"use client";

import * as React from "react";

import {
  RecessedWell,
  WellGradients,
  type CellGlassMaterial,
} from "./cell-glass-stage";
import { PUNCH_OUTER_RADIUS, PUNCHED_PORT_INSET } from "./cell-model";
import { pipeDesign, type PipeFamily } from "./pipe-visuals";

/**
 * A punched port: a real hole through the card. The card's shell cuts the
 * disc out of its plate (`punchedHoleMask`) and the glass stage bores the
 * frost under it, so what shows in the hole is the canvas floor and the pipe
 * itself, routed to the port's centre under the card. This socket draws only
 * what sits on the cut: the bore wall's shade and lip, the hover glow, and the
 * port's fitting at the pipe's end.
 *
 * Drawn in the card's own units, centred on the port, inside its hit target.
 * Each socket carries its own copy of the well paints under an id of its own,
 * so a card draws correctly with or without a stage on the page.
 */

/**
 * Where a port's label may start, from the plate's content edge: clear of
 * the well's lip with a 3px gap. The lip ends at
 * `PUNCHED_PORT_INSET + PUNCH_OUTER_RADIUS` from the card's outer edge, which
 * is 4px plate inset and 1px border further out than the content edge.
 */
export const PUNCHED_LABEL_INSET = Math.ceil(
  PUNCHED_PORT_INSET + PUNCH_OUTER_RADIUS - 5 + 3,
);

/** The drawing box, in flow units: the lip fits inside it. */
const BOX = 30;

export interface PunchedPortSocketProps {
  /** The card edge the port faces: inputs left, outputs right. */
  side: "left" | "right";
  color: string;
  sequence: boolean;
  /** A pipe runs into the hole (the stage draws it, under the card). */
  connected: boolean;
  /** A connection being dragged is over the port: the hole glows. */
  hot: boolean;
  /** The pointer is over the port: the hole glows. */
  hovered?: boolean;
  material?: CellGlassMaterial;
  pipe?: PipeFamily;
}

export function PunchedPortSocket({
  side,
  color,
  sequence,
  connected,
  hot,
  hovered = false,
  material = "frost",
  pipe = "glass",
}: PunchedPortSocketProps) {
  const prefix = `punch-${React.useId().replace(/[^\w-]/g, "_")}-`;
  return (
    <svg
      aria-hidden="true"
      data-punched-socket={connected ? "connected" : "open"}
      data-port-ring={sequence ? "list" : "single"}
      width={BOX}
      height={BOX}
      viewBox={`${-BOX / 2} ${-BOX / 2} ${BOX} ${BOX}`}
      style={{ display: "block", overflow: "visible", pointerEvents: "none" }}
    >
      <defs>
        <WellGradients prefix={prefix} />
      </defs>
      <RecessedWell
        well={{
          key: "punched",
          centre: { x: 0, y: 0 },
          exit: side,
          pipeColor: color,
          portColor: color,
          portSequence: sequence,
          pipeTwin: sequence,
        }}
        liquid={material === "liquid"}
        design={pipeDesign(pipe, "opus")}
        prefix={prefix}
        open
        outerRadius={PUNCH_OUTER_RADIUS}
        stubOpacity={0}
        glow={hot || hovered}
      />
    </svg>
  );
}
