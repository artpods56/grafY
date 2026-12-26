"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { IconButton } from "@/components/ui/button";
import { ColorWell } from "@/components/ui/color-field";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";

import {
  ANNOTATION_PALETTE,
  annotationHexFromToken,
} from "../annotation-palette";
import {
  CellCardToolbar,
  CellResizeGrip,
  useCellInteractionStore,
} from "../CellCanvasContext";
import { annotationColorVars } from "../cell-card-geometry";
import type { AnnotationCardSurfaceData } from "../cell-contracts";
import { CELL_SIZE } from "../cell-model";
import {
  stopCardDrag,
  styled,
  useResolvedCardState,
  type CellCardBaseProps,
} from "./CellOperatorCard";
import {
  editorEvents,
  useInlineCardText,
  type InlineCardTextProps,
} from "./use-inline-card-text";

/**
 * Sticky notes: the author's layer, drawn under every card.
 *
 * A note is bare text with no fill and no border. Text is written in place: a
 * double press opens the editor, and the editor stops every key and press, so
 * typing never deletes, pans or drags the canvas.
 */

const s = stylex.create({
  root: {
    position: "absolute",
    top: 0,
    left: 0,
    boxSizing: "border-box",
    pointerEvents: "auto",
    touchAction: "none",
    userSelect: "none",
  },
  selected: {
    outlineWidth: "1.5px",
    outlineStyle: "dashed",
    outlineColor: tokens.colorAccentBorder,
    outlineOffset: "2px",
  },
  note: {
    position: "absolute",
    inset: 0,
    margin: 0,
    paddingBlock: "4px",
    paddingInline: "6px",
    overflow: "hidden",
    fontSize: "14px",
    lineHeight: 1.4,
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    // A note is bare type: as that fades, its footprint takes a faint tint so
    // the note does not vanish from the zoomed-out canvas.
    borderRadius: "8px",
    backgroundColor:
      "color-mix(in srgb, currentColor calc((1 - var(--cell-micro-text-opacity, 1)) * 8%), transparent)",
  },
  empty: { opacity: 0.45 },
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
    resize: "none",
    userSelect: "text",
  },
  well: { display: "inline-flex" },
  swatch: {
    display: "block",
    width: "12px",
    height: "12px",
    borderRadius: "9999px",
    borderWidth: "1px",
    borderStyle: "solid",
  },
});

export interface CellAnnotationCardProps
  extends CellCardBaseProps, InlineCardTextProps {
  surface: AnnotationCardSurfaceData;
  /** `#rrggbb`, as the document stores it. */
  onColorChange?: (cardId: string, color: string) => void;
  onTextChange?: (cardId: string, text: string) => void;
}

const PLACEHOLDER = "Write a note";

function CellAnnotationCardImpl(props: CellAnnotationCardProps) {
  const {
    card,
    surface,
    visualOffset,
    onCardPointerDown,
    onResizeStart,
    onResizeMove,
    onResizeEnd,
    onColorChange,
    onTextChange,
    passive = false,
  } = props;
  const state = useResolvedCardState(card.id, props);
  const store = useCellInteractionStore();
  // The canvas opens a note it has just added; a double press opens any.
  const { editing, editorRef, open, close } = useInlineCardText(
    card.id,
    onTextChange !== undefined,
    props,
  );

  const finish = (value: string) => {
    close();
    if (value !== surface.bodyText) onTextChange?.(card.id, value);
  };

  const x = card.col * CELL_SIZE + (visualOffset?.x ?? 0);
  const y = card.row * CELL_SIZE + (visualOffset?.y ?? 0);
  // Neutral notes are plain text colour; a chosen colour tints the type.
  const ink =
    surface.color === "slate"
      ? tokens.colorText
      : annotationColorVars(surface.color).text;
  const showToolbar = state.selected && !state.dragging && !editing && !passive;

  return (
    <div
      data-cell-card="true"
      data-card-id={card.id}
      data-card-kind="annotation"
      data-annotation-color={surface.color}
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
          color: ink,
          cursor: editing ? "text" : state.dragging ? "grabbing" : "grab",
        },
        s.root,
        state.selected && s.selected,
      )}
    >
      {editing ? (
        <textarea
          ref={editorRef}
          data-annotation-editor="text"
          aria-label="Note text"
          defaultValue={surface.bodyText}
          maxLength={8000}
          placeholder={PLACEHOLDER}
          onBlur={(event) => finish(event.currentTarget.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (isComposingKeyEvent(event.nativeEvent)) return;
            if (event.key === "Escape") {
              event.preventDefault();
              event.currentTarget.blur();
            }
          }}
          {...editorEvents}
          {...stylex.props(s.note, s.editor)}
        />
      ) : (
        <p
          data-annotation-body="true"
          {...stylex.props(s.note, surface.bodyText === "" && s.empty)}
        >
          <span {...stylex.props(zoomInk.micro)}>
            {surface.bodyText || PLACEHOLDER}
          </span>
        </p>
      )}
      {onColorChange ? (
        <CellCardToolbar visible={showToolbar} position="top">
          {ANNOTATION_PALETTE.map(([token]) => {
            const swatch = annotationColorVars(token);
            return (
              <IconButton
                key={token}
                size="2xs"
                variant="ghost"
                label={`Colour ${token}`}
                pressed={token === surface.color}
                data-annotation-swatch={token}
                onPointerDown={stopCardDrag}
                onClick={() =>
                  onColorChange(card.id, annotationHexFromToken(token))
                }
              >
                <span
                  aria-hidden="true"
                  {...styled(
                    // Solid, so the six read as colours; the tint is too faint.
                    {
                      backgroundColor: swatch.text,
                      borderColor: swatch.border,
                    },
                    s.swatch,
                  )}
                />
              </IconButton>
            );
          })}
          <span onPointerDown={stopCardDrag} {...stylex.props(s.well)}>
            <ColorWell
              label="Custom colour"
              size="dense"
              block={false}
              value={annotationHexFromToken(surface.color)}
              onChange={(hex) => onColorChange(card.id, hex)}
            />
          </span>
        </CellCardToolbar>
      ) : null}
      {(card.resizable ?? true) ? (
        <CellResizeGrip
          cardId={card.id}
          edge="se"
          visible={state.selected && !state.dragging && !passive}
          onResizeStart={onResizeStart}
          onResizeMove={onResizeMove}
          onResizeEnd={onResizeEnd}
        />
      ) : null}
    </div>
  );
}

export const CellAnnotationCard = React.memo(CellAnnotationCardImpl);
