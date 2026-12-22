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
import { cellCornerRadius } from "../cell-glass-stage";
import { CELL_SIZE } from "../cell-model";
import type { NamedGraphPresentation } from "../named-graph-presentation";
import { NamedGraphContent } from "./NamedGraphContent";
import {
  stopCardDrag,
  styled,
  useResolvedCardState,
  type CellCardBaseProps,
} from "./CellOperatorCard";

/**
 * Notes and sections: the author's layer, drawn under every card.
 *
 * A section tints the glass until collapsed into a graph capsule. A note
 * is bare text with no fill and no border. Text is written in
 * place: a double press opens the editor, and the editor stops every key and
 * press, so typing never deletes, pans or drags the canvas.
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
  passThrough: { pointerEvents: "none" },
  section: { borderWidth: "1px", borderStyle: "solid" },
  selected: {
    outlineWidth: "1.5px",
    outlineStyle: "dashed",
    outlineColor: tokens.colorAccentBorder,
    outlineOffset: "2px",
  },
  // A section's name: type set on the glass, not a badge.
  title: {
    position: "absolute",
    top: "8px",
    left: "12px",
    right: "12px",
    margin: 0,
    fontSize: "12px",
    fontWeight: 600,
    lineHeight: 1.3,
    letterSpacing: "0.01em",
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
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
  titleEditor: { right: "auto", width: "calc(100% - 24px)", height: "1.3em" },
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

export interface CellAnnotationCardProps extends CellCardBaseProps {
  surface: AnnotationCardSurfaceData;
  namedGraph?: NamedGraphPresentation;
  /** `#rrggbb`, as the document stores it. */
  onColorChange?: (cardId: string, color: string) => void;
  onTextChange?: (cardId: string, text: string) => void;
  onTitleChange?: (cardId: string, title: string) => void;
  /**
   * The card the canvas has open for typing. A card drawn on its own keeps the
   * state itself.
   */
  inlineEditingCardId?: string | null;
  onSetInlineEditingCardId?: (cardId: string | null) => void;
}

const PLACEHOLDER = { note: "Write a note", section: "Untitled graph" };

function stopEditorEvent(event: React.SyntheticEvent): void {
  event.stopPropagation();
}

/** Where the words live: a note's text, a section's name, else nowhere. */
function written(surface: AnnotationCardSurfaceData): string | null {
  if (surface.variant === "note") return surface.bodyText;
  if (surface.variant === "section") return surface.title;
  return null;
}

function CellAnnotationCardImpl(props: CellAnnotationCardProps) {
  const {
    card,
    surface,
    visualOffset,
    corners = "rounded",
    onCardPointerDown,
    onResizeStart,
    onResizeMove,
    onResizeEnd,
    onColorChange,
    onTextChange,
    onTitleChange,
    inlineEditingCardId,
    onSetInlineEditingCardId,
    passive = false,
  } = props;
  const state = useResolvedCardState(card.id, props);
  const store = useCellInteractionStore();
  const colors = annotationColorVars(surface.color);
  const words = written(surface);
  const onWords = surface.variant === "note" ? onTextChange : onTitleChange;
  const canWrite = words !== null && onWords !== undefined;
  // The canvas opens a thing it has just added; a double press opens any.
  const [localEditing, setLocalEditing] = React.useState(false);
  const controlled = onSetInlineEditingCardId !== undefined;
  const editing =
    canWrite && (controlled ? inlineEditingCardId === card.id : localEditing);
  const setEditing = (next: boolean) => {
    if (!controlled) setLocalEditing(next);
    else if (next) onSetInlineEditingCardId(card.id);
    else if (inlineEditingCardId === card.id) onSetInlineEditingCardId(null);
  };
  const editorRef = React.useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  React.useEffect(() => {
    if (!editing) return;
    const editor = editorRef.current;
    if (!editor) return;
    editor.focus({ preventScroll: true });
    editor.setSelectionRange(editor.value.length, editor.value.length);
  }, [editing]);

  const finish = (value: string) => {
    setEditing(false);
    if (value !== words) onWords?.(card.id, value);
  };

  const x = card.col * CELL_SIZE + (visualOffset?.x ?? 0);
  const y = card.row * CELL_SIZE + (visualOffset?.y ?? 0);
  const section = surface.variant === "section";
  const note = surface.variant === "note";
  const graph = section ? props.namedGraph : undefined;
  // Neutral notes are plain text colour; a chosen colour tints the type.
  const ink =
    note && surface.color === "slate" ? tokens.colorText : colors.text;
  const resizable = card.resizable ?? true;
  const showToolbar = state.selected && !state.dragging && !editing && !passive;

  const editor = editing ? (
    section ? (
      <input
        ref={editorRef}
        data-annotation-editor="title"
        aria-label="Graph name"
        defaultValue={surface.title}
        maxLength={200}
        placeholder={PLACEHOLDER.section}
        onBlur={(event) => finish(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (isComposingKeyEvent(event.nativeEvent)) return;
          if (event.key === "Enter" || event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onKeyUp={stopEditorEvent}
        onKeyPress={stopEditorEvent}
        onCopy={stopEditorEvent}
        onCut={stopEditorEvent}
        onPaste={stopEditorEvent}
        onDoubleClick={stopEditorEvent}
        onPointerDown={stopCardDrag}
        {...stylex.props(!graph && s.title, s.editor, !graph && s.titleEditor)}
      />
    ) : (
      <textarea
        ref={editorRef}
        data-annotation-editor="text"
        aria-label="Note text"
        defaultValue={surface.bodyText}
        maxLength={8000}
        placeholder={PLACEHOLDER.note}
        onBlur={(event) => finish(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (isComposingKeyEvent(event.nativeEvent)) return;
          if (event.key === "Escape") {
            event.preventDefault();
            event.currentTarget.blur();
          }
        }}
        onKeyUp={stopEditorEvent}
        onKeyPress={stopEditorEvent}
        onCopy={stopEditorEvent}
        onCut={stopEditorEvent}
        onPaste={stopEditorEvent}
        onDoubleClick={stopEditorEvent}
        onPointerDown={stopCardDrag}
        {...stylex.props(s.note, s.editor)}
      />
    )
  ) : null;

  return (
    <div
      data-cell-card="true"
      data-card-id={card.id}
      data-card-kind="annotation"
      data-annotation-variant={surface.variant}
      data-annotation-color={surface.color}
      data-graph-collapsed={graph?.collapsed}
      data-graph-isolated={graph?.isolated}
      data-graph-active={graph?.active}
      data-selected={state.selected ? "true" : "false"}
      data-dragging={state.dragging ? "true" : "false"}
      data-editing={editing ? "true" : "false"}
      data-passive={passive ? "true" : undefined}
      onPointerDown={(event) => onCardPointerDown?.(card.id, event)}
      onDoubleClick={() => {
        if (canWrite) setEditing(true);
      }}
      onPointerEnter={() => store?.setHoveredCard(card.id)}
      onPointerLeave={() => store?.setHoveredCard(null)}
      {...styled(
        {
          width: card.widthCells * CELL_SIZE,
          height: card.heightCells * CELL_SIZE,
          transform: `translate(${x}px, ${y}px)`,
          color: graph ? tokens.colorText : ink,
          cursor: editing
            ? "text"
            : graph?.collapsed
              ? "default"
              : state.dragging
                ? "grabbing"
                : "grab",
          ...(section && !graph
            ? {
                backgroundColor: colors.fill,
                borderColor: colors.border,
                borderRadius: cellCornerRadius(corners),
              }
            : {}),
        },
        s.root,
        graph && !graph.collapsed && s.passThrough,
        section && !graph && s.section,
        state.selected && !graph && s.selected,
      )}
    >
      {graph ? (
        <NamedGraphContent
          card={card}
          graph={graph}
          color={surface.color}
          name={surface.title || PLACEHOLDER.section}
          editor={editor}
          selected={state.selected}
          hovered={state.hovered}
          corners={corners}
          well={props.well}
          material={props.material}
          cardFill={props.cardFill}
          pipe={props.pipe}
          onColorChange={onColorChange}
        />
      ) : section ? (
        (editor ?? (
          <p
            data-annotation-label="true"
            {...stylex.props(s.title, surface.title === "" && s.empty)}
          >
            <span {...stylex.props(zoomInk.title)}>
              {surface.title || (state.selected ? PLACEHOLDER.section : "")}
            </span>
          </p>
        ))
      ) : null}
      {note
        ? (editor ?? (
            <p
              data-annotation-body="true"
              {...stylex.props(s.note, surface.bodyText === "" && s.empty)}
            >
              <span {...stylex.props(zoomInk.micro)}>
                {surface.bodyText || PLACEHOLDER.note}
              </span>
            </p>
          ))
        : null}
      {onColorChange && !graph ? (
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
      {resizable && !graph?.collapsed ? (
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
