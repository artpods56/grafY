import * as stylex from "@stylexjs/stylex";
import { Files, File } from "lucide-react";
import { Button } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";
import type { WorldPoint } from "../cell-model";
import { CellCardShell, type CellCardBaseProps } from "./CellOperatorCard";

const s = stylex.create({
  source: {
    width: "100%",
    height: "100%",
    paddingInlineStart: "12px",
    paddingInlineEnd: "38px",
    textAlign: "left",
    justifyContent: "flex-start",
    whiteSpace: "normal",
    fontSize: tokens.fontSizeXs,
  },
  name: {
    display: "-webkit-box",
    WebkitLineClamp: 3,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    overflowWrap: "anywhere",
    lineHeight: "13px",
  },
});

/** A direct value has one action: inspect the connection that holds it. */
export function CellOriginSource({
  card,
  selected,
  passive,
  anchor,
  onInspect,
  ...appearance
}: Pick<
  CellCardBaseProps,
  | "card"
  | "visualOffset"
  | "material"
  | "corners"
  | "well"
  | "pipe"
  | "cardFill"
  | "connectedPortIds"
  | "passive"
  | "selected"
> & {
  anchor: WorldPoint;
  onInspect: (pipeId: string, anchor: WorldPoint) => void;
}) {
  const source = card.originSource;
  if (!source) return null;
  const Icon = card.ports[0]?.shape === "many" ? Files : File;
  return (
    <CellCardShell
      {...appearance}
      card={card}
      kind="origin"
      titleIcon={<Icon size={13} aria-hidden="true" />}
      state={{ selected: !!selected, dragging: false, hovered: false }}
      resizable={false}
      passive={passive}
      rootData={{ "data-origin-source": card.id }}
    >
      <Button
        size="xs"
        variant="plain"
        xstyle={s.source}
        title={card.subtitle}
        aria-label={`Inspect connection from ${card.subtitle}`}
        inert={passive}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={() => onInspect(source.pipeId, anchor)}
      >
        <span {...stylex.props(s.name, zoomInk.micro)}>{card.subtitle}</span>
      </Button>
    </CellCardShell>
  );
}
