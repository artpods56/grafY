"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowDown,
  ArrowUp,
  Eye,
  EyeOff,
  GripVertical,
  RotateCcw,
} from "lucide-react";

import type { GeoRenderLayer } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { Button, IconButton } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { Slider } from "@/components/ui/slider";

import { clampedNumberChange } from "./control-primitives";
import type { LookupPinGroup } from "./edit-overlay";
import {
  layerDropIndex,
  reduceLayerDrag,
  type LayerDrag,
  type LayerDragAction,
  type LayerDropSide,
} from "./layer-order";
import { s } from "./styles";
import {
  CategorizedPointControls,
  RasterControls,
  VectorControls,
} from "./style-controls";

/** The layer's name is the disclosure control, so it has to truncate in one line. */
const local = stylex.create({
  disclosure: {
    minWidth: 0,
    justifyContent: "flex-start",
    textAlign: "left",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  draggable: { cursor: "grab", ":active": { cursor: "grabbing" } },
  grip: { flexShrink: 0, color: tokens.colorSubtle },
  name: { overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  dragging: { opacity: 0.45 },
  above: { boxShadow: `inset 0 2px 0 ${tokens.colorAccent}` },
  below: { boxShadow: `inset 0 -2px 0 ${tokens.colorAccent}` },
  overlayHeading: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: "6px",
    minWidth: 0,
  },
  overlayRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto auto",
    alignItems: "center",
    gap: "6px",
    minHeight: "25px",
    paddingInlineStart: "8px",
  },
  overlayName: {
    overflow: "hidden",
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  overlayHidden: { color: tokens.colorSubtle },
  overlayCount: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontVariantNumeric: "tabular-nums",
    whiteSpace: "nowrap",
  },
});

/**
 * The temporary pins a live lookup put on the map for the record in hand, one
 * row per source with its count. They are not part of the map artifact: they
 * are drawn above every layer, cannot be reordered under one, and only hide.
 */
export function LookupOverlayInspector({
  groups,
  hidden,
  onToggle,
}: {
  groups: readonly LookupPinGroup[];
  hidden: ReadonlySet<string>;
  onToggle: (key: string) => void;
}) {
  return (
    <section
      aria-label="Lookup results"
      data-lookup-overlay-inspector=""
      {...stylex.props(s.layer)}
    >
      <div {...stylex.props(local.overlayHeading)}>
        <span {...stylex.props(s.featureKicker)}>Lookup results</span>
        <span {...stylex.props(s.featureMeta)}>Above all layers</span>
      </div>
      {groups.map((group) => {
        const isHidden = hidden.has(group.key);
        return (
          <div
            key={group.key}
            data-lookup-overlay-group={group.key}
            {...stylex.props(local.overlayRow)}
          >
            <span
              title={group.key}
              {...stylex.props(
                local.overlayName,
                isHidden && local.overlayHidden,
              )}
            >
              {group.key}
            </span>
            <span {...stylex.props(local.overlayCount)}>
              {group.count} {group.count === 1 ? "pin" : "pins"}
            </span>
            <IconButton
              label={`${isHidden ? "Show" : "Hide"} ${group.key} lookup pins`}
              onClick={() => onToggle(group.key)}
            >
              {isHidden ? <EyeOff size={13} /> : <Eye size={13} />}
            </IconButton>
          </div>
        );
      })}
    </section>
  );
}

export function LayerList({
  layers,
  expandedLayerId,
  onToggle,
  onChange,
  onMove,
  onReset,
}: {
  layers: readonly GeoRenderLayer[];
  expandedLayerId: string | null;
  onToggle: (id: string) => void;
  onChange: (index: number, layer: GeoRenderLayer) => void;
  onMove: (from: number, to: number) => void;
  onReset: (index: number, id: string) => void;
}) {
  const [drag, dispatch] = React.useReducer(reduceLayerDrag, { kind: "idle" });
  // Keep the draw indices for edits and numbering. Only the rows are reversed.
  const rows = layers.map((layer, index) => (
    <LayerInspector
      key={layer.id}
      layer={layer}
      index={index}
      count={layers.length}
      expanded={expandedLayerId === layer.id}
      onExpandedChange={() => onToggle(layer.id)}
      onChange={(next) => onChange(index, next)}
      onMove={onMove}
      onReset={() => onReset(index, layer.id)}
      drag={drag}
      dispatch={dispatch}
    />
  ));
  return <div>{rows.reverse()}</div>;
}

function dropSide(event: React.DragEvent<HTMLElement>): LayerDropSide {
  const rect = event.currentTarget.getBoundingClientRect();
  return event.clientY < rect.top + rect.height / 2 ? "above" : "below";
}

function LayerInspector({
  drag,
  dispatch,
  layer,
  index,
  count,
  expanded,
  onExpandedChange,
  onChange,
  onMove,
  onReset,
}: {
  drag: LayerDrag;
  dispatch: React.Dispatch<LayerDragAction>;
  layer: GeoRenderLayer;
  index: number;
  count: number;
  expanded: boolean;
  onExpandedChange: () => void;
  onChange: (layer: GeoRenderLayer) => void;
  onMove: (from: number, to: number) => void;
  onReset: () => void;
}) {
  const dragging = drag.kind === "dragging";
  const side =
    dragging && drag.target?.index === index ? drag.target.side : null;
  return (
    <section
      {...stylex.props(
        s.layer,
        dragging && drag.from === index && local.dragging,
        side === "above" && local.above,
        side === "below" && local.below,
      )}
      onDragOver={(event) => {
        if (!dragging) return;
        event.preventDefault();
        event.stopPropagation();
        event.dataTransfer.dropEffect = "move";
        dispatch({ type: "over", index, side: dropSide(event) });
      }}
      onDragLeave={(event) => {
        if (
          !dragging ||
          (event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget))
        )
          return;
        dispatch({ type: "leave", index });
      }}
      onDrop={(event) => {
        if (!dragging) return;
        event.preventDefault();
        event.stopPropagation();
        const to = layerDropIndex(drag.from, index, dropSide(event));
        dispatch({ type: "end" });
        if (to !== drag.from) onMove(drag.from, to);
      }}
    >
      <div {...stylex.props(s.layerHeader)}>
        <Button
          variant="ghost"
          size="xs"
          aria-expanded={expanded}
          title={layer.title}
          draggable={count > 1}
          onDragStart={(event) => {
            if (count < 2) return;
            // The map shell cancels native drags outside these handles.
            event.stopPropagation();
            event.dataTransfer.effectAllowed = "move";
            event.dataTransfer.setData(
              "application/x-grafy-map-layer",
              layer.id,
            );
            dispatch({ type: "start", index });
          }}
          onDragEnd={() => dispatch({ type: "end" })}
          xstyle={[local.disclosure, count > 1 && local.draggable]}
          onClick={onExpandedChange}
        >
          {count > 1 ? (
            <span
              aria-hidden="true"
              title="Drag to reorder"
              {...stylex.props(local.grip)}
            >
              <GripVertical size={13} />
            </span>
          ) : null}
          <span {...stylex.props(local.name)}>
            {index + 1}. {layer.title}
          </span>
        </Button>
        <span {...stylex.props(s.layerActions)}>
          <IconButton
            label={`Move ${layer.title} down in the map stack`}
            disabled={index === 0}
            onClick={() => onMove(index, index - 1)}
          >
            <ArrowDown size={12} />
          </IconButton>
          <IconButton
            label={`Move ${layer.title} up in the map stack`}
            disabled={index === count - 1}
            onClick={() => onMove(index, index + 1)}
          >
            <ArrowUp size={12} />
          </IconButton>
          {/* The icon and its name say which way it toggles, so no `pressed`. */}
          <IconButton
            label={`${layer.visible ? "Hide" : "Show"} ${layer.title}`}
            onClick={() => onChange({ ...layer, visible: !layer.visible })}
          >
            {layer.visible ? <Eye size={13} /> : <EyeOff size={13} />}
          </IconButton>
        </span>
      </div>
      {expanded ? (
        <div {...stylex.props(s.controls)}>
          <div {...stylex.props(s.controlGrid)}>
            <Slider
              size="dense"
              className="nodrag nopan nowheel"
              xstyle={s.controlWide}
              label="Layer opacity"
              value={layer.opacity}
              min={0}
              max={1}
              step={0.05}
              onValueChange={(opacity) => onChange({ ...layer, opacity })}
            />
            <Field
              label="Min zoom"
              size="dense"
              className="nodrag nopan nowheel"
            >
              <TextInput
                type="number"
                value={layer.min_zoom}
                min={0}
                max={layer.max_zoom}
                step={1}
                onChange={clampedNumberChange(0, layer.max_zoom, (min_zoom) =>
                  onChange({ ...layer, min_zoom }),
                )}
              />
            </Field>
            <Field
              label="Max zoom"
              size="dense"
              className="nodrag nopan nowheel"
            >
              <TextInput
                type="number"
                value={layer.max_zoom}
                min={layer.min_zoom}
                max={24}
                step={1}
                onChange={clampedNumberChange(layer.min_zoom, 24, (max_zoom) =>
                  onChange({ ...layer, max_zoom }),
                )}
              />
            </Field>
          </div>
          {layer.style.kind === "vector" ? (
            <VectorControls
              value={layer.style}
              onChange={(style) => onChange({ ...layer, style })}
            />
          ) : layer.style.kind === "categorized_points" ? (
            <CategorizedPointControls
              value={layer.style}
              onChange={(style) => onChange({ ...layer, style })}
            />
          ) : (
            <RasterControls
              value={layer.style}
              onChange={(style) => onChange({ ...layer, style })}
            />
          )}
          <Button size="xs" variant="secondary" onClick={onReset}>
            <RotateCcw size={11} />
            Reset layer
          </Button>
        </div>
      ) : null}
    </section>
  );
}
