"use client";

import {
  useReducer,
  useMemo,
  useEffect,
  useRef,
  useState,
  type PointerEvent,
} from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import type OpenSeadragon from "openseadragon";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { Button } from "@/components/ui/button";
import { usePaneChrome } from "./presentation/pane-chrome-context";
import {
  areaLabel,
  exceedsSingleCropLimit,
  singleCropError,
  withinPage,
  withinArea,
  wholePage,
  reduceDraft,
  startDraft,
  type TiffWindow,
  type Size,
  type Point,
  type Draft,
  type Action,
} from "./tiff-window";

const s = stylex.create({
  target: {
    position: "absolute",
    inset: 0,
    zIndex: 1,
    touchAction: "none",
    cursor: "crosshair",
  },
  hint: {
    position: "absolute",
    top: 4,
    left: 4,
    right: 4,
    zIndex: 2,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 4,
    padding: "4px 6px",
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
});

export type TiffWindowSelection = {
  window: TiffWindow;
  bounds?: TiffWindow;
  wholePage?: boolean;
  singleCrop?: boolean;
  readOnly?: boolean;
  editing?: boolean;
  onCancel?: () => void;
  onChange?: (window: TiffWindow, whole?: boolean) => void;
};

export function TiffWindowSelector({
  viewer,
  PixelPoint,
  size,
  selection,
  editing,
  ready = true,
}: {
  viewer: OpenSeadragon.Viewer;
  PixelPoint: typeof OpenSeadragon.Point;
  size: Size;
  selection: TiffWindowSelection;
  editing: boolean;
  ready?: boolean;
}) {
  const [layer] = useState(() => {
    const element = document.createElement("div");
    element.style.pointerEvents = "none";
    return element;
  });
  const bounds = selection.bounds ?? wholePage(selection.window.page, size);
  const [state, dispatch] = useReducer(
    (state: Draft, action: Action) => reduceDraft(state, action, bounds),
    selection.window,
    startDraft,
  );
  const { drag, mode } = state;
  const shown = editing ? state.window : selection.window;
  const valid = withinPage(bounds, size) && withinArea(shown, bounds);
  const large = exceedsSingleCropLimit(shown);
  const target = useRef<HTMLDivElement>(null);
  function cancel() {
    if (!drag) {
      selection.onCancel?.();
      return;
    }
    dispatch({ type: "cancel" });
    if (target.current?.hasPointerCapture(drag.pointerId))
      target.current.releasePointerCapture(drag.pointerId);
  }
  function key(event: React.KeyboardEvent) {
    event.stopPropagation();
    if (event.key === "Escape") cancel();
  }
  useEffect(() => {
    const image = viewer.world.getItemAt(0);
    if (!image) return;
    viewer.addOverlay(
      layer,
      image.imageToViewportRectangle(0, 0, size.width, size.height),
    );
    return () => {
      viewer.removeOverlay(layer);
    };
  }, [viewer, layer, size.width, size.height]);

  function pixelAt(event: PointerEvent<HTMLDivElement>): Point | null {
    const image = viewer.world.getItemAt(0);
    const element = event.currentTarget;
    const bounds = element.getBoundingClientRect();
    if (!image || !bounds.width || !bounds.height) return null;
    // Client coordinates include React Flow's canvas zoom. OSD uses the
    // viewer's unscaled layout pixels.
    const point = image.viewerElementToImageCoordinates(
      new PixelPoint(
        ((event.clientX - bounds.left) * element.clientWidth) / bounds.width,
        ((event.clientY - bounds.top) * element.clientHeight) / bounds.height,
      ),
    );
    return { x: Math.round(point.x), y: Math.round(point.y) };
  }

  function pointer(
    event: PointerEvent<HTMLDivElement>,
    type: "start" | "update" | "end",
  ) {
    if (
      type === "start"
        ? event.button !== 0 || drag
        : drag?.pointerId !== event.pointerId
    )
      return;
    const point = pixelAt(event);
    if (!point) {
      dispatch({ type: "cancel" });
      return;
    }
    event.stopPropagation();
    if (type === "start") {
      event.currentTarget.focus({ preventScroll: true });
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    dispatch({ type, point, pointerId: event.pointerId });
  }
  function interrupt(event: PointerEvent<HTMLDivElement>) {
    if (drag?.pointerId === event.pointerId) dispatch({ type: "cancel" });
  }
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null);
  const slots = useMemo(
    () => (editing ? { subHeader: <div ref={setToolbarHost} /> } : null),
    [editing],
  );
  const inPane = usePaneChrome(slots);
  useEffect(() => {
    if (editing) target.current?.focus({ preventScroll: true });
  }, [editing]);
  const toolbar = (
    <div
      {...stylex.props(s.toolbar, !inPane && s.hint)}
      onKeyDown={key}
      onPointerDown={(e) => e.stopPropagation()}
    >
      {(["Draw", "Move", "Pan"] as const).map((value) => (
        <Button
          key={value}
          size="xs"
          aria-pressed={mode === value}
          variant={mode === value ? "primary" : "secondary"}
          disabled={!!drag || (value === "Move" && !valid)}
          onClick={() => dispatch({ type: "mode", mode: value })}
        >
          {value}
        </Button>
      ))}
      <Button
        size="xs"
        variant="secondary"
        disabled={!!drag}
        onClick={() => dispatch({ type: "whole" })}
      >
        {selection.bounds ? "Whole area" : "Whole page"}
      </Button>
      <span role="status">
        {areaLabel(shown)}
        {large ? " · " + singleCropError(shown) : ""}
      </span>
      <Button size="xs" variant="ghost" onClick={cancel}>
        Cancel
      </Button>
      <Button
        size="xs"
        disabled={
          !ready || !valid || !!drag || (!!selection.singleCrop && large)
        }
        onClick={() =>
          selection.onChange?.(
            shown,
            shown.width === bounds.width && shown.height === bounds.height,
          )
        }
      >
        Apply
      </Button>
    </div>
  );
  return (
    <>
      {createPortal(
        <svg
          viewBox={`0 0 ${size.width} ${size.height}`}
          width="100%"
          height="100%"
          role="img"
          aria-label="Detection window"
        >
          {!editing && (
            <path
              d={`M${shown.col + shown.width / 2} ${shown.row + shown.height / 2}h0`}
              stroke="deepskyblue"
              strokeLinecap="round"
              strokeWidth={7}
              vectorEffect="non-scaling-stroke"
            />
          )}
          <rect
            x={shown.col}
            y={shown.row}
            width={shown.width}
            height={shown.height}
            fill="deepskyblue"
            fillOpacity={editing ? 0.14 : 0.04}
            stroke="deepskyblue"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
          {selection.bounds && (
            <rect
              aria-label="Input window boundary"
              x={bounds.col}
              y={bounds.row}
              width={bounds.width}
              height={bounds.height}
              fill="none"
              stroke="orange"
              strokeDasharray="6 4"
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
            />
          )}
        </svg>,
        layer,
      )}
      {editing && (
        <>
          {mode !== "Pan" && (
            <div
              ref={target}
              {...stylex.props(s.target)}
              tabIndex={-1}
              aria-label="Draw or move the detection window"
              onKeyDown={key}
              onPointerDown={(e) => pointer(e, "start")}
              onPointerMove={(e) => pointer(e, "update")}
              onPointerUp={(e) => pointer(e, "end")}
              onPointerCancel={interrupt}
              onLostPointerCapture={interrupt}
            />
          )}
          {inPane ? toolbarHost && createPortal(toolbar, toolbarHost) : toolbar}
        </>
      )}
    </>
  );
}
