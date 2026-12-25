"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { isComposingKeyEvent } from "@/lib/keyboard";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useCellInteractionStore } from "../CellCanvasContext";
import type { GraphFrameSurfaceData } from "../cell-contracts";
import { CELL_SIZE } from "../cell-model";
import type { NamedGraphPresentation } from "../named-graph-presentation";
import {
  styled,
  useResolvedCardState,
  type CellCardBaseProps,
} from "./CellOperatorCard";
import { NamedGraphContent } from "./NamedGraphContent";
import {
  editorEvents,
  useInlineCardText,
  type InlineCardTextProps,
} from "./use-inline-card-text";

/**
 * A Graph on the canvas (ADR 0041): a tinted zone behind its members with the
 * name and what can be done with it on top, or the whole of it folded into a
 * capsule.
 *
 * The zone lets a press through, so a marquee can start between the steps inside.
 * The header drags the Graph. An empty frame has nothing inside to reach, and
 * drags from anywhere.
 */

/** As long as Core lets a Graph name be. */
const NAME_MAX = 160;

const s = stylex.create({
  root: {
    position: "absolute",
    top: 0,
    left: 0,
    boxSizing: "border-box",
    color: tokens.colorText,
    pointerEvents: "auto",
    touchAction: "none",
    userSelect: "none",
  },
  passThrough: { pointerEvents: "none" },
  editor: {
    boxSizing: "border-box",
    width: "100%",
    height: "100%",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: "inherit",
    font: "inherit",
    letterSpacing: "inherit",
    lineHeight: "inherit",
    outline: "none",
    userSelect: "text",
  },
});

export interface CellNamedGraphProps
  extends CellCardBaseProps, InlineCardTextProps {
  surface: GraphFrameSurfaceData;
  /** Without it the frame only shows what it is, e.g. on a picture of a canvas. */
  graph?: NamedGraphPresentation;
  editable?: boolean;
  /** Cards are held over the frame and would join the Graph. */
  dropTarget?: boolean;
}

function cursorFor(editing: boolean, folded: boolean, dragging: boolean) {
  if (editing) return "text";
  if (folded) return "default";
  return dragging ? "grabbing" : "grab";
}

function CellNamedGraphImpl(props: CellNamedGraphProps) {
  const {
    card,
    surface,
    graph,
    editable = false,
    dropTarget = false,
    visualOffset,
    passive = false,
    onCardPointerDown,
  } = props;
  const state = useResolvedCardState(card.id, props);
  const store = useCellInteractionStore();
  const onRename = editable ? graph?.onRename : undefined;
  const { editing, editorRef, open, close } = useInlineCardText(
    card.id,
    onRename !== undefined,
    props,
  );
  const folded = graph?.collapsed === true;
  const empty = surface.memberIds.length === 0;

  const finish = (value: string) => {
    close();
    const name = value.trim();
    // A Graph always has a name, so an emptied field leaves the old one.
    if (name && name !== surface.name) onRename?.(name);
  };

  const x = card.col * CELL_SIZE + (visualOffset?.x ?? 0);
  const y = card.row * CELL_SIZE + (visualOffset?.y ?? 0);

  return (
    <div
      data-cell-card="true"
      data-card-id={card.id}
      data-card-kind="graph"
      data-graph-id={surface.graphId}
      data-graph-color={surface.color}
      data-graph-collapsed={folded}
      data-graph-isolated={graph?.isolated}
      data-graph-active={graph?.active}
      data-graph-empty={empty ? "true" : undefined}
      data-graph-drop-target={dropTarget ? "true" : undefined}
      data-selected={state.selected ? "true" : "false"}
      data-dragging={state.dragging ? "true" : "false"}
      data-editing={editing ? "true" : "false"}
      data-passive={passive ? "true" : undefined}
      onPointerDown={(event) => onCardPointerDown?.(card.id, event)}
      onDoubleClick={open}
      onPointerEnter={() => store?.setHoveredCard(card.id)}
      onPointerLeave={() => store?.setHoveredCard(null)}
      {...styled(
        {
          width: card.widthCells * CELL_SIZE,
          height: card.heightCells * CELL_SIZE,
          transform: `translate(${x}px, ${y}px)`,
          cursor: cursorFor(editing, folded, state.dragging),
        },
        s.root,
        !folded && !empty && s.passThrough,
      )}
    >
      <NamedGraphContent
        card={card}
        surface={surface}
        graph={graph}
        editable={editable}
        dropTarget={dropTarget}
        selected={state.selected}
        hovered={state.hovered}
        corners={props.corners}
        well={props.well}
        material={props.material}
        cardFill={props.cardFill}
        pipe={props.pipe}
        onStartRename={onRename && open}
        editor={
          editing ? (
            <input
              ref={editorRef}
              data-graph-name-editor="true"
              aria-label={t("graph.name.label")}
              defaultValue={surface.name}
              maxLength={NAME_MAX}
              onBlur={(event) => finish(event.currentTarget.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (isComposingKeyEvent(event.nativeEvent)) return;
                if (event.key === "Escape")
                  event.currentTarget.value = surface.name;
                if (event.key === "Enter" || event.key === "Escape") {
                  event.preventDefault();
                  event.currentTarget.blur();
                }
              }}
              {...editorEvents}
              {...stylex.props(s.editor)}
            />
          ) : null
        }
      />
    </div>
  );
}

export const CellNamedGraph = React.memo(CellNamedGraphImpl);
