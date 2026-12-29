"use client";

import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";
import { areaLabel, wholePage, withinPage } from "./tiff-window";
import { visibleFrame, sameArea, paddedArea } from "./image-frame";
import { artifactThumbnailUrl } from "@/lib/api/artifacts";
import { t } from "@/lib/i18n";
import { useCanvasCallback } from "../authoring/useCanvasCallback";
import { AreaMiniMap } from "./AreaMiniMap";
import { areaProblem, type TiffWindow } from "./tiff-window";
import type OpenSeadragon from "openseadragon";
import * as stylex from "@stylexjs/stylex";
import {
  ChevronLeft,
  ChevronRight,
  Diff,
  Image as ImageIcon,
  Map as MapIcon,
  Maximize,
  Maximize2,
  Minus,
  Pencil,
  Plus,
  RotateCw,
} from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import {
  TiffLayers,
  useScanPreview,
  type ScanPreview,
  type LayerControls,
} from "./TiffLayers";
import { imageFailure } from "./image-failure";
import { ApiError, notifyUnauthorized } from "@/lib/api/client";
import {
  getImageInfo,
  imagePath,
  imageThumbnailUrl,
  imageTileUrl,
} from "@/lib/api/images";
import type { ImageInfo, TiffRegionDiff } from "@/lib/api/contract";
import { tokens } from "@/lib/stylex/tokens.stylex";
import type { AreaViewer } from "./use-area-camera";
import { TiffAreaOverlay, type AreaSession } from "./TiffAreaOverlay";
import { TiffRegionsEditOverlay } from "./editors/tiff-text-regions/TiffRegionsEditOverlay";
import type { EditableTextRegion } from "./editors/tiff-text-regions/types";
import type {
  TiffTextRegionsEditorAction,
  TiffTextRegionsEditorState,
} from "./editors/tiff-text-regions/tiff-text-regions-editor-reducer";
import {
  readingLabel,
  svgNamespace,
  type PixelPolygon,
  type PixelPolyline,
} from "./tiff-reading-label";
import {
  deletedRegionText,
  modifiedRegionText,
  type TiffRegionChanges,
} from "./tiff-region-diff";
import { mountRegionOverview } from "./tiff-region-overview";
import { GeoMapArtifactRenderer } from "./geo-map-artifact-renderer";
import { mapInteractionProps } from "./geo-map/map-interaction-props";
import { PlateShine } from "./plate-shine";
import type { PaneChromeSlots } from "./presentation/chrome-types";
import { usePaneChrome } from "./presentation/pane-chrome-context";
import { useViewSessionPane } from "./presentation/view-session-context";
import {
  normalizeSessionImageRegion,
  normalizedRegionToPixels,
  type NormalizedImageRegion,
} from "./artifact-renderers/image-viewer-viewport";

const CONTROL_HEIGHT = 20; // IconButton's 2xs size.
const CONTROL_INSET = 4;
/** Smallest zoom relative to Fit. Below this, Zoom out stays disabled. */
const PAGE_ZOOM_FLOOR = 0.25;

type TiffZoomChrome = {
  percent: number;
  canZoomOut: boolean;
  canZoomIn: boolean;
};

function readTiffZoom(viewer: OpenSeadragon.Viewer): TiffZoomChrome | null {
  const home = viewer.viewport.getHomeZoom();
  const zoom = viewer.viewport.getZoom();
  if (!Number.isFinite(home) || home === 0 || !Number.isFinite(zoom))
    return null;
  const ratio = zoom / home;
  const max = viewer.viewport.getMaxZoom();
  return {
    percent: Math.round(ratio * 100),
    canZoomOut: ratio > PAGE_ZOOM_FLOOR + 1e-4,
    canZoomIn: !Number.isFinite(max) || zoom < max - 1e-4,
  };
}

function sameTiffZoom(
  a: TiffZoomChrome | null,
  b: TiffZoomChrome | null,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.percent === b.percent &&
    a.canZoomOut === b.canZoomOut &&
    a.canZoomIn === b.canZoomIn
  );
}

const s = stylex.create({
  root: {
    containerType: "inline-size",
    position: "relative",
    width: "100%",
    height: "100%",
    backgroundColor: tokens.colorSurface,
  },
  // The tile surface is its own layer. The controls are a later sibling, so
  // they stay above the canvas OpenSeadragon appends into this element.
  viewport: {
    position: "absolute",
    inset: 0,
    zIndex: 0,
    overflow: "hidden",
  },
  mapViewport: {
    bottom: CONTROL_HEIGHT + CONTROL_INSET * 2,
    overflow: "auto",
  },
  thumbnail: {
    position: "absolute",
    width: "100%",
    height: "100%",
    objectFit: "contain",
    zIndex: 0,
  },
  controls: {
    position: "absolute",
    bottom: CONTROL_INSET,
    insetInline: 38,
    marginInline: "auto",
    width: "fit-content",
    maxWidth: "calc(100% - 76px)",
    zIndex: 3,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    backgroundColor: tokens.colorSurface,
    borderRadius: tokens.radiusSm,
    boxShadow: tokens.shadowNodeRaised,
    fontSize: tokens.fontSizeXs,
  },
  topControls: { top: 8, bottom: "auto" },
  group: {
    display: "flex",
    gap: 2,
    alignItems: "center",
    whiteSpace: "nowrap",
  },
  belowLayers: { top: 38 },
  reading: {
    position: "absolute",
    top: 4,
    left: 4,
    right: 4,
    zIndex: 1,
    width: "fit-content",
    maxWidth: "calc(100% - 8px)",
    overflowWrap: "anywhere",
    backgroundColor: tokens.colorSurface,
    color: tokens.colorText,
    borderRadius: tokens.radiusSm,
    padding: "6px 9px",
    fontSize: tokens.fontSizeXs,
  },
  status: {
    position: "absolute",
    top: 4,
    left: 4,
    right: 4,
    zIndex: 1,
    backgroundColor: tokens.colorSurface,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    padding: 6,
  },
  // A live tool's answer, waiting to be accepted: the accent, dashed, and never
  // under the pointer, so a preview is unmistakably not the page's own regions.
  preview: {
    pointerEvents: "none",
  },
  previewRegion: {
    fill: tokens.colorAccent,
    fillOpacity: 0.12,
    stroke: tokens.colorAccent,
    strokeWidth: 2,
  },
  multiline: { whiteSpace: "pre-line" },
  diffLegend: {
    position: "absolute",
    top: 4,
    left: 4,
    zIndex: 2,
    display: "flex",
    gap: 10,
    width: "fit-content",
    maxWidth: "calc(100% - 8px)",
    backgroundColor: tokens.colorSurface,
    color: tokens.colorMuted,
    borderRadius: tokens.radiusSm,
    boxShadow: tokens.shadowNodeRaised,
    padding: "4px 9px",
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
  },
  // Under the loading or notice line, the layer controls, or both.
  diffLegendBelowStatus: { top: 34 },
  diffLegendBelowLayers: { top: 38 },
  diffLegendBelowBoth: { top: 68 },
  addedText: { color: tokens.colorSuccess },
  changedText: { color: tokens.colorWarning },
  removedText: { color: tokens.colorDanger },
  addedRegion: {
    fill: tokens.colorSuccess,
    fillOpacity: 0.18,
    stroke: tokens.colorSuccess,
    strokeWidth: 2,
  },
  modifiedRegion: {
    fill: tokens.colorWarning,
    fillOpacity: 0.18,
    stroke: tokens.colorWarning,
    strokeWidth: 3,
  },
  deletedRegion: {
    fill: tokens.colorDanger,
    fillOpacity: 0.04,
    stroke: tokens.colorDanger,
    strokeWidth: 2,
  },
  unchangedRegion: {
    fill: tokens.colorMuted,
    fillOpacity: 0.05,
    stroke: tokens.colorMuted,
    strokeOpacity: 0.5,
    strokeWidth: 1,
  },
  // A region that opens a reading or a change detail, for pointer and keyboard.
  selectableRegion: {
    pointerEvents: "visiblePainted",
    cursor: "pointer",
  },
  // A detected-only region: hover shows a tooltip, but there is nothing to open.
  hoverRegion: {
    pointerEvents: "visiblePainted",
  },
});

export { imageFailure } from "./image-failure";
export type { PixelPolygon } from "./tiff-reading-label";

/**
 * The regions a finished live call found, drawn over the scan until the pane
 * accepts or dismisses them. Tagged so a test can tell a preview from the page's
 * own regions, and `pointer-events: none`, so nothing here is clickable.
 */
function LivePreviewOverlayLayer({
  viewer,
  size,
  polygons,
}: {
  viewer: OpenSeadragon.Viewer;
  size: { width: number; height: number };
  polygons: readonly PixelPolygon[];
}) {
  const [layer] = useState(() => {
    const element = document.createElement("div");
    element.style.pointerEvents = "none";
    return element;
  });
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
  return createPortal(
    <svg
      viewBox={`0 0 ${size.width} ${size.height}`}
      width="100%"
      height="100%"
      aria-hidden="true"
      data-live-tool-preview-regions={polygons.length}
      {...stylex.props(s.preview)}
    >
      {polygons.map((points, index) => (
        <polygon
          key={index}
          points={points.map(([x, y]) => `${x},${y}`).join(" ")}
          strokeDasharray="6 4"
          vectorEffect="non-scaling-stroke"
          {...stylex.props(s.previewRegion)}
        />
      ))}
    </svg>,
    layer,
  );
}

export interface TiffRegionEditorSession {
  readonly active: boolean;
  readonly canEdit: boolean;
  readonly state: TiffTextRegionsEditorState | null;
  readonly dispatch: React.Dispatch<TiffTextRegionsEditorAction>;
  readonly onStartEdit: () => void;
  readonly renderControls?: (ctx: {
    shortcutsActive: boolean;
    view: AreaViewer | null;
  }) => React.ReactNode;
}

type TiffOverlay = {
  /** A dense idle card: draw the outlines alone, on one canvas. */
  overview?: boolean;
  /** Says what the regions are when they are not this result's own. */
  notice?: string;
  page: number;
  polygons: readonly PixelPolygon[];
  readings?: readonly (string | null)[];
  centerlines?: readonly (PixelPolyline | null | undefined)[];
  bounds: { col: number; row: number; width: number; height: number };
  /** Set while the person is comparing these regions with their origin. */
  diff?: TiffRegionChanges;
};

/** The show-changes toggle and what its legend says. */
export interface TiffDiffControl {
  readonly pressed: boolean;
  readonly onToggle: () => void;
  readonly summary?: TiffRegionDiff["summary"];
  readonly status: "idle" | "loading" | "ready" | "error";
}

// The frame may grow to four times the size at which the whole page fits
// before the page starts magnifying again. OpenSeadragon reads its minimum zoom
// as a fraction of home (the whole page in the frame), so this is a fraction of
// the frame whatever the frame and whatever the page's shape.
const PAGE_SHRINK_FLOOR = 0.25;

/**
 * Grow or shrink the tile surface without changing how big the scan is drawn.
 *
 * A card's frame is a window onto the page: a bigger frame shows more page, not
 * the same page bigger. OpenSeadragon's own resize does the opposite, because
 * its zoom is a magnification relative to the frame (`getBounds().width` is
 * `1 / zoom`), so holding that number across a resize redraws the page
 * proportionally wider. What has to stay fixed is screen pixels per page, which
 * means dividing the held zoom by the width the surface just gained — and it has
 * to stay fixed under the top-left, the corner opposite the grip a card is
 * dragged by, so the page does not slide out from under the pointer.
 */
export function keepScaleOnSurfaceResize({
  viewer,
  Point,
  element,
}: {
  viewer: OpenSeadragon.Viewer;
  Point: typeof OpenSeadragon.Point;
  element: HTMLElement;
}): void {
  const viewport = viewer.viewport;
  const size = new Point(element.clientWidth || 1, element.clientHeight || 1);
  const previous = viewport.getContainerSize();
  // An observer fires once as soon as it starts watching, and a drag commits a
  // layout the surface has already been given.
  if (previous.equals(size)) return;
  const held = viewport.getBounds(true);
  const zoom = viewport.getZoom(true) * (previous.x / size.x);
  viewport.resize(size, false);
  viewport.zoomTo(zoom, undefined, true);
  const moved = viewport.getBounds(true);
  viewport.panBy(new Point(held.x - moved.x, held.y - moved.y), true);
  // Then let the page stop at the frame's edge, and stop shrinking at the
  // floor, instead of floating loose until the next gesture touches it.
  viewport.applyConstraints(true);
}

function svgPolygon(points: PixelPolygon): SVGPolygonElement {
  const polygon = document.createElementNS(svgNamespace, "polygon");
  polygon.setAttribute("points", points.map(([x, y]) => `${x},${y}`).join(" "));
  polygon.setAttribute("vector-effect", "non-scaling-stroke");
  return polygon;
}

function markDiffRegion(
  polygon: SVGPolygonElement,
  kind: "added" | "modified" | "deleted" | "unchanged",
  style: stylex.StyleXStyles,
) {
  polygon.setAttribute("data-diff", kind);
  polygon.setAttribute("class", stylex.props(style).className ?? "");
}

function addTooltip(polygon: SVGPolygonElement, text: string) {
  const tooltip = document.createElementNS(svgNamespace, "title");
  tooltip.textContent = text;
  polygon.append(tooltip);
}

/** Adds a StyleX class to an SVG element, keeping any class already set. */
function addStylexClass(element: SVGElement, style: stylex.StyleXStyles) {
  const { className } = stylex.props(style);
  if (!className) return;
  const existing = element.getAttribute("class");
  element.setAttribute(
    "class",
    existing ? `${existing} ${className}` : className,
  );
}

/** Makes a region a button, for the pointer and the keyboard alike. */
function makeSelectable(
  polygon: SVGPolygonElement,
  label: string,
  onSelect: () => void,
) {
  polygon.setAttribute("role", "button");
  polygon.setAttribute("tabindex", "0");
  polygon.setAttribute("aria-label", label);
  addStylexClass(polygon, s.selectableRegion);
  polygon.addEventListener("click", onSelect);
  polygon.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    onSelect();
  });
}

export function createTiffOverlay(
  width: number,
  height: number,
  polygons: readonly PixelPolygon[],
  inspection?: {
    readings: readonly (string | null)[];
    centerlines?: TiffOverlay["centerlines"];
    onSelect: (text: string) => void;
  },
  diff?: {
    changes: TiffRegionChanges;
    onSelect: (text: string) => void;
  },
): HTMLDivElement {
  const layer = document.createElement("div");
  layer.style.pointerEvents = "none";
  const svg = document.createElementNS(svgNamespace, "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("height", "100%");
  svg.setAttribute(
    "aria-label",
    `${polygons.length} ${inspection ? "recognized" : "detected"} text regions`,
  );
  svg.setAttribute("role", inspection || diff ? "group" : "img");
  for (const [index, points] of polygons.entries()) {
    const polygon = svgPolygon(points);
    const reading = inspection
      ? (inspection.readings[index] ?? "No text recognized")
      : null;
    const change = diff?.changes.modified.get(index);
    const added = diff?.changes.added.has(index) ?? false;
    if (!diff) {
      polygon.setAttribute("fill", "gold");
      polygon.setAttribute("fill-opacity", "0.2");
      polygon.setAttribute("stroke", "darkorange");
      polygon.setAttribute("stroke-width", "2");
    } else if (change) {
      markDiffRegion(polygon, "modified", s.modifiedRegion);
    } else if (added) {
      markDiffRegion(polygon, "added", s.addedRegion);
    } else {
      markDiffRegion(polygon, "unchanged", s.unchangedRegion);
    }

    if (diff && change) {
      const text = modifiedRegionText(change);
      addTooltip(polygon, text);
      makeSelectable(polygon, text, () => diff.onSelect(text));
    } else {
      if (added) addTooltip(polygon, "Added");
      else if (reading !== null) addTooltip(polygon, reading);
      if (inspection && reading !== null) {
        const label = added ? `Added: ${reading}` : reading;
        makeSelectable(polygon, label, () => inspection.onSelect(reading));
      } else if (added) {
        // Hover only: a detected-only region has nothing more to open.
        addStylexClass(polygon, s.hoverRegion);
      }
    }
    svg.append(polygon);
    if (inspection) {
      const label = readingLabel(
        points,
        inspection.readings[index],
        inspection.centerlines?.[index],
      );
      if (label) svg.append(label);
    }
  }
  // Removed regions go last, over what replaced them.
  for (const region of diff?.changes.deleted ?? []) {
    const polygon = svgPolygon(region.polygon);
    const text = deletedRegionText(region);
    markDiffRegion(polygon, "deleted", s.deletedRegion);
    polygon.setAttribute("stroke-dasharray", "6 4");
    addTooltip(polygon, text);
    makeSelectable(polygon, text, () => diff?.onSelect(text));
    svg.append(polygon);
  }
  layer.append(svg);
  return layer;
}

function tileSource(path: string, page: number, info: ImageInfo) {
  return {
    width: info.width,
    height: info.height,
    tileSize: info.tile_size,
    minLevel: info.min_level,
    maxLevel: info.max_level,
    tileOverlap: 0,
    getTileUrl: (z: number, x: number, y: number) =>
      imageTileUrl(path, page, { z, x, y, extension: info.tile_format }),
  };
}

export function TiffArtifactView({
  workspaceId,
  artifactId,
  areaSession,
  onInfo,
  viewerKey,
  name,
  preview,
  overlay,
  outdatedNotice,
  area,
  pagination,
  onSize,
  onRequestOpenInStage,
  regionEditor,
  previewRegions,
  diffControl,
}: {
  workspaceId: string;
  artifactId: string;
  areaSession?: AreaSession;
  onInfo?: (info: ImageInfo, page: number) => void;
  /**
   * Stable identity shared by scans that swap tiles in place (a virtual raster
   * and its underlying source TIFF). Defaults to `artifactId` so switching to
   * any unrelated TIFF remounts `TiffPage` cleanly with fresh state.
   */
  viewerKey?: string;
  name: string;
  preview?: ScanPreview;
  overlay?: TiffOverlay;
  /**
   * Set while `overlay` belongs to an older result: it still picks the page, but
   * its regions are not drawn, and this says why.
   */
  outdatedNotice?: string;
  /** The fixed area this raster was cut to: drawn, framed and never edited. */
  area?: TiffWindow;
  /** A pane owns the browsed page even while its crop dimensions are pending. */
  pagination?: { page: number; onChange: (page: number) => void };
  /** The page's pixel size, once its tile pyramid describes it. */
  onSize?: (width: number, height: number, page: number) => void;
  /**
   * Opens this scan in the Stage. Shown on a canvas card, and omitted in a pane,
   * which already is the view.
   */
  onRequestOpenInStage?: () => void;
  regionEditor?: TiffRegionEditorSession;
  /**
   * Regions a live tool call found on this page, previewed until the pane takes
   * or dismisses them. Page pixels, like `overlay`.
   */
  previewRegions?: readonly EditableTextRegion[];
  /** Offered when these regions have an origin to be compared with. */
  diffControl?: TiffDiffControl;
}) {
  const locked = !!(area || (areaSession?.fieldsSlot && preview?.area));
  const initialPage = area?.page ?? overlay?.page ?? 0;
  const scope = JSON.stringify([
    workspaceId,
    viewerKey ?? artifactId,
    preview?.resultId,
    initialPage,
  ]);
  const [browse, setBrowse] = useState<{ scope: string; page: number } | null>(
    null,
  );
  const page =
    pagination?.page ?? (browse?.scope === scope ? browse.page : initialPage);
  const [attempt, setAttempt] = useState(0);
  const changePage = useCallback(
    (next: number) => {
      if (pagination) pagination.onChange(next);
      else setBrowse({ scope, page: next });
    },
    [pagination, scope],
  );
  const { controls, tileId } = useScanPreview(
    workspaceId,
    artifactId,
    page,
    preview,
  );

  // Text and linked cards can know the source page before the descriptor
  // tells us whether the virtual thumbnail has only logical page zero.
  const windowed = preview?.area ?? controls?.raster?.window;
  const waitingForWindow =
    page > 0 && !windowed && !controls?.raster && !controls?.failed;
  const picture = !preview?.virtual
    ? imageThumbnailUrl(imagePath(workspaceId, tileId), page)
    : waitingForWindow
      ? undefined
      : artifactThumbnailUrl(
          workspaceId,
          artifactId,
          1024,
          windowed ? 0 : page,
        );

  // An external View Session aims this pane at a page and a region of it.
  // Each `(session_id, revision)` is applied once — the page turn here, the
  // region by the page component once its viewer is open — so a person's own
  // paging, panning, and zooming are never fought afterwards.
  const session = useViewSessionPane();
  const sessionViewport =
    session?.viewport?.kind === "image" ? session.viewport : null;
  const sessionKey =
    session !== null && sessionViewport !== null
      ? `${session.session_id}\u0002${session.revision}`
      : "";
  const sessionRegion = useMemo(
    () =>
      sessionViewport ? normalizeSessionImageRegion(sessionViewport) : null,
    [sessionViewport],
  );
  const sessionPageKeyRef = useRef("");
  const sessionRegionKeyRef = useRef("");
  const changePageRef = useRef(changePage);
  useEffect(() => {
    changePageRef.current = changePage;
  }, [changePage]);
  useEffect(() => {
    if (locked || !sessionViewport || !sessionKey) return;
    if (sessionPageKeyRef.current === sessionKey) return;
    const wanted = sessionViewport.page;
    sessionPageKeyRef.current = sessionKey;
    if (wanted == null || wanted === page) return;
    changePageRef.current(wanted);
  }, [sessionKey, sessionViewport, page, locked]);

  return (
    <TiffPage
      // Flipping between a preprocessed virtual raster and its underlying
      // source TIFF shares `viewerKey`, swapping tiles in place without losing
      // the camera; switching to any unrelated scan changes the key and
      // remounts with fresh info, viewer, and bounds.
      key={`${workspaceId}:${viewerKey ?? artifactId}:${page}:${attempt}`}
      artifactId={tileId}
      areaSession={areaSession}
      onInfo={onInfo}
      picture={picture}
      layersPath={imagePath(workspaceId, artifactId)}
      path={imagePath(workspaceId, tileId)}
      page={page}
      name={name}
      onPage={changePage}
      layerControls={controls}
      overlay={overlay?.page === page ? overlay : undefined}
      outdatedNotice={outdatedNotice}
      area={area}
      regionEditor={regionEditor}
      previewRegions={previewRegions}
      diffControl={diffControl}
      shortcutsActive
      allowPageChange={!locked && !overlay}
      onSize={onSize}
      onRetry={() => setAttempt(attempt + 1)}
      onRequestOpenInStage={onRequestOpenInStage}
      sessionRegion={sessionRegion}
      sessionRegionKey={sessionKey}
      sessionRegionAppliedRef={sessionRegionKeyRef}
    />
  );
}

function fit(
  viewer: OpenSeadragon.Viewer,
  area: TiffWindow | null,
  pad: number,
) {
  const image = viewer.world.getItemAt(0);
  if (!image) return;
  if (!area) {
    viewer.viewport.goHome();
    return;
  }
  const surface = viewer.viewport.getContainerSize();
  const r = paddedArea(area, { width: surface.x, height: surface.y }, pad);
  viewer.viewport.fitBounds(
    image.imageToViewportRectangle(r.x, r.y, r.width, r.height),
    true,
  );
}

function usePageSource(path: string | null, page: number) {
  const [source, setSource] = useState<
    | { path: string; info: ImageInfo; error: null }
    | { path: string; info: null; error: string }
    | null
  >(null);
  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    getImageInfo(path, page, controller.signal)
      .then((info) => {
        if (!controller.signal.aborted) setSource({ path, info, error: null });
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        setSource({
          path,
          info: null,
          error: imageFailure(failure instanceof ApiError ? failure.status : 0),
        });
      });
    return () => controller.abort();
  }, [path, page]);
  return source;
}

function TiffPage({
  picture,
  layersPath,
  artifactId,
  areaSession,
  onInfo,
  path,
  page,
  name,
  onPage,
  onRetry,
  layerControls,
  overlay,
  outdatedNotice,
  area,
  allowPageChange,
  onSize,
  onRequestOpenInStage,
  regionEditor,
  previewRegions,
  diffControl,
  shortcutsActive,
  sessionRegion,
  sessionRegionKey,
  sessionRegionAppliedRef,
}: {
  artifactId: string;
  areaSession?: AreaSession;
  onInfo?: (info: ImageInfo, page: number) => void;
  picture?: string;
  layersPath: string;
  path: string;
  page: number;
  name: string;
  onPage: (page: number) => void;
  onRetry: () => void;
  layerControls?: LayerControls;
  onSize?: (width: number, height: number, page: number) => void;
  overlay?: TiffOverlay;
  outdatedNotice?: string;
  area?: TiffWindow;
  allowPageChange: boolean;
  onRequestOpenInStage?: () => void;
  regionEditor?: TiffRegionEditorSession;
  previewRegions?: readonly EditableTextRegion[];
  diffControl?: TiffDiffControl;
  shortcutsActive: boolean;
  /** A View Session's region of this page, as image fractions. */
  sessionRegion: NormalizedImageRegion | null;
  /** `(session_id, revision)` this region belongs to; empty, none is pending. */
  sessionRegionKey: string;
  /** The last revision whose region was framed, shared across page remounts. */
  sessionRegionAppliedRef: React.RefObject<string>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const viewer = useRef<OpenSeadragon.Viewer | null>(null);
  const [opened, setOpened] = useState<{
    viewer: OpenSeadragon.Viewer;
    Point: typeof OpenSeadragon.Point;
    Rect: typeof OpenSeadragon.Rect;
  } | null>(null);
  const hasFramedResult = useRef(false);
  // The raster owns the editor geometry even when the source TIFF supplies
  // the displayed tiles. Keep its request alive across comparison switches.
  const layers = usePageSource(layersPath, page);
  const original = usePageSource(path === layersPath ? null : path, page);
  const source = path === layersPath ? layers : original;
  const matchingSource = source?.path === path && source.info ? source : null;
  const layersInfo = layers?.path === layersPath ? layers.info : null;
  const info = matchingSource?.info ?? layers?.info ?? original?.info ?? null;
  const [showMap, setShowMap] = useState(false);
  const [mapHeight, setMapHeight] = useState<number>();
  const canShowMap =
    info !== null && "georeferenced" in info && info.georeferenced === true;
  const [thumbnailReady, setThumbnailReady] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [tileError, setTileError] = useState<string | null>(null);
  const error =
    tileError ??
    (source?.path === path ? source.error : null) ??
    (areaSession?.fieldsSlot && layers?.path === layersPath
      ? layers.error
      : null);
  const editor = !!areaSession?.fieldsSlot;
  const editing = !!areaSession;
  const draft = areaSession?.draft;
  const ready = draft?.phase === "ready" ? draft : null;
  const fieldsSlot = areaSession?.fieldsSlot;
  const problem = draft ? areaProblem(draft) : null;
  const areaStatus =
    problem === "outside-map" || problem === "outside-page"
      ? t(problem === "outside-map" ? "area.outsideMap" : "area.outsidePage")
      : ready && !ready.window
        ? t("area.hint")
        : undefined;
  const hasSelection = !!ready?.window;
  const cancel = useCanvasCallback(() => {
    if (ready?.drag) areaSession?.dispatch({ type: "interrupt" });
    else areaSession?.onCancel();
  });
  const [selectedReading, setSelectedReading] = useState<{
    overlay: TiffOverlay;
    text: string;
  } | null>(null);
  // A reading belongs to the overlay it was opened from: a new overlay (the
  // diff toggled, another result, another page) closes the detail panel, so a
  // deleted ghost or modified entry never leaves a stale reading behind.
  const [prevOverlay, setPrevOverlay] = useState(overlay);
  if (prevOverlay !== overlay) {
    setPrevOverlay(overlay);
    setSelectedReading(null);
  }
  const regionState = regionEditor?.active ? regionEditor.state : null;
  const previewPolygons = useMemo(
    () =>
      previewRegions && previewRegions.length > 0
        ? previewRegions.map((region) => region.polygon)
        : null,
    [previewRegions],
  );
  const regionDispatch = regionEditor?.dispatch;
  const editingRegions = regionState !== null;
  const bounds = overlay?.bounds;
  const home = useMemo(() => {
    if (bounds) return { ...bounds, page };
    if (!layersInfo) return null;
    const frame =
      ready?.frame ??
      visibleFrame(layersInfo, page, area ?? layerControls?.preview.area);
    return editor || !sameArea(frame, wholePage(page, layersInfo))
      ? frame
      : null;
  }, [
    bounds,
    editor,
    layersInfo,
    page,
    ready?.frame,
    area,
    layerControls?.preview,
  ]);
  const padding = editor ? 24 : 0;
  useEffect(() => {
    if (editingRegions && info) {
      regionDispatch?.({
        type: "set_page_size",
        width: info.width,
        height: info.height,
      });
    }
  }, [editingRegions, info, regionDispatch]);
  // A card hands over a fresh callback every render, while the page is fetched
  // by path and page number. The size goes to whichever callback is current.
  const reportInfo = useEffectEvent((next: ImageInfo) => onInfo?.(next, page));
  const reportSize = useEffectEvent((next: ImageInfo) =>
    onSize?.(next.width, next.height, page),
  );
  useEffect(() => {
    if (layersInfo) reportInfo(layersInfo);
  }, [layersInfo]);
  useEffect(() => {
    if (matchingSource) reportSize(matchingSource.info);
  }, [matchingSource]);

  // Keep the path and its format together, including while a new request
  // is pending. Only changes to the pyramid geometry rebuild the viewer.
  const tileKey = info
    ? `${info.width}x${info.height}@${info.tile_size}/${info.min_level}-${info.max_level}`
    : "";
  const latestSource = useEffectEvent(() => matchingSource);
  const openedPathRef = useRef<string | null>(null);
  const surfaceResize = useRef<ResizeObserver | null>(null);

  useEffect(() => {
    // A pending import belongs to one source, but an installed viewer lives
    // across source changes with the same pyramid geometry.
    return () => {
      surfaceResize.current?.disconnect();
      surfaceResize.current = null;
      viewer.current?.destroy();
      viewer.current = null;
      setOpened(null);
    };
  }, [showMap, tileKey, page]);

  useEffect(() => {
    if (showMap || !thumbnailReady || !matchingSource || viewer.current) return;
    let disposed = false;
    import("openseadragon")
      .then(({ default: osd }) => {
        if (disposed || !host.current || latestSource() !== matchingSource)
          return;
        const current = matchingSource;
        const element = host.current;
        const instance = osd({
          element,
          // Firefox caps WebGL contexts per tab, so use the 2D canvas drawer.
          drawer: "canvas",
          showNavigationControl: false,
          showNavigator: false,
          loadTilesWithAjax: true,
          ajaxWithCredentials: true,
          imageLoaderLimit: 4,
          immediateRender: true,
          blendTime: 0,
          animationTime: 0.2,
          visibilityRatio: 1,
          minZoomImageRatio: PAGE_SHRINK_FLOOR,
          constrainDuringPan: true,
          maxZoomPixelRatio: 2,
          // Its own resize holds the zoom, and so magnifies the page with the
          // card. This surface is watched here instead.
          autoResize: false,
          // Re-opening a tile source (the `Original | Layers` swap)
          // keeps the camera and the region overlays instead of fitting the
          // whole page again: a virtual raster keeps the source's page
          // dimensions, so the same viewport rectangle names the same area.
          preserveViewport: true,
          preserveOverlays: true,
          gestureSettingsMouse: { clickToZoom: false, dblClickToZoom: true },
          tileSources: tileSource(current.path, page, current.info),
        });
        viewer.current = instance;
        openedPathRef.current = current.path;
        instance.addHandler("open", () => {
          setTileError(null);
          // Re-arm the one-shot loaded flag for the newly opened tile source.
          instance.addHandler("tile-loaded", markLoaded);
          setOpened({ viewer: instance, Point: osd.Point, Rect: osd.Rect });
        });
        function markLoaded() {
          instance.removeHandler("tile-loaded", markLoaded);
          setLoaded(true);
        }
        instance.addHandler("tile-loaded", markLoaded);
        instance.addHandler("tile-load-failed", (event) => {
          const status = event.tileRequest?.status ?? 0;
          if (status === 401) notifyUnauthorized();
          setTileError(imageFailure(status));
        });
        if (typeof ResizeObserver !== "undefined") {
          surfaceResize.current = new ResizeObserver(() =>
            keepScaleOnSurfaceResize({
              viewer: instance,
              Point: osd.Point,
              element,
            }),
          );
          surfaceResize.current.observe(element);
        }
      })
      .catch(() => {
        if (!disposed) setTileError(imageFailure(0));
      });
    return () => {
      disposed = true;
    };
  }, [showMap, thumbnailReady, matchingSource, page]);

  // The `Original | Layers` toggle swaps the scan's tiles in place:
  // `viewer.open` on the same instance, with `preserveViewport` holding the
  // person's zoom and pan and `preserveOverlays` holding the polygons.
  useEffect(() => {
    const instance = viewer.current;
    if (!instance || !matchingSource || openedPathRef.current === path) return;
    openedPathRef.current = path;
    setLoaded(false);
    instance.open({ tileSource: tileSource(path, page, matchingSource.info) });
  }, [path, page, matchingSource]);

  useEffect(() => {
    if (!showMap || !host.current || typeof ResizeObserver === "undefined")
      return;
    const element = host.current;
    const observer = new ResizeObserver(() =>
      setMapHeight(element.clientHeight),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [showMap]);

  useEffect(() => {
    if (!opened || showMap) return;
    const { viewer } = opened;
    const image = viewer.world.getItemAt(0);
    if (!image) return;
    if (!bounds) image.setClip(null);
    else
      image.setClip(
        new opened.Rect(bounds.col, bounds.row, bounds.width, bounds.height),
      );
    if (hasFramedResult.current || !home) return;
    fit(viewer, home, padding);
    hasFramedResult.current = true;
  }, [opened, bounds, showMap, home, padding]);

  // The session's region, framed once per revision on the page it names, once
  // the tile source describes that page. Applied after the result framing so
  // the newest instruction wins, and it claims `hasFramedResult` so a result
  // frame never pulls the camera back from the region just asked for.
  useEffect(() => {
    if (
      !opened ||
      !info ||
      showMap ||
      !sessionRegion ||
      !sessionRegionKey ||
      sessionRegionAppliedRef.current === sessionRegionKey
    )
      return;
    const { viewer } = opened;
    const image = viewer.world.getItemAt(0);
    if (!image) return;
    const { col, row, width, height } = normalizedRegionToPixels(
      sessionRegion,
      info.width,
      info.height,
    );
    viewer.viewport.fitBounds(
      image.imageToViewportRectangle(col, row, width, height),
      true,
    );
    sessionRegionAppliedRef.current = sessionRegionKey;
    hasFramedResult.current = true;
  }, [
    opened,
    info,
    showMap,
    sessionRegion,
    sessionRegionKey,
    sessionRegionAppliedRef,
  ]);

  const outdated = outdatedNotice !== undefined;
  useEffect(() => {
    if (!opened || !info || !overlay || editingRegions || showMap || outdated)
      return;
    const { viewer } = opened;
    const image = viewer.world.getItemAt(0);
    if (!image) return;
    if (overlay.overview && overlay.polygons.length >= 256) {
      const dispose = mountRegionOverview(
        viewer,
        image,
        overlay.polygons,
        !!overlay.readings,
      );
      if (dispose) return dispose;
    }
    const select = (text: string) => setSelectedReading({ overlay, text });
    const layer = createTiffOverlay(
      info.width,
      info.height,
      overlay.polygons,
      overlay.readings
        ? {
            readings: overlay.readings,
            centerlines: overlay.centerlines,
            onSelect: select,
          }
        : undefined,
      overlay.diff ? { changes: overlay.diff, onSelect: select } : undefined,
    );
    viewer.addOverlay(
      layer,
      image.imageToViewportRectangle(0, 0, info.width, info.height),
    );
    return () => {
      viewer.removeOverlay(layer);
    };
  }, [opened, info, overlay, editingRegions, showMap, outdated]);

  const [viewZoom, setViewZoom] = useState<{
    viewer: OpenSeadragon.Viewer;
    chrome: TiffZoomChrome;
  } | null>(null);
  const onPageRef = useRef(onPage);
  useEffect(() => {
    onPageRef.current = onPage;
  }, [onPage]);
  const onRetryRef = useRef(onRetry);
  useEffect(() => {
    onRetryRef.current = onRetry;
  }, [onRetry]);
  const startEditRef = useRef(regionEditor?.onStartEdit);
  useEffect(() => {
    startEditRef.current = regionEditor?.onStartEdit;
  }, [regionEditor?.onStartEdit]);
  const goToPage = useCallback((next: number) => {
    onPageRef.current(next);
  }, []);
  const retryImage = useCallback(() => {
    onRetryRef.current();
  }, []);
  const startRegionEdit = useCallback(() => {
    startEditRef.current?.();
  }, []);
  const zoomOut = useCallback(() => {
    viewer.current?.viewport.zoomBy(0.5);
  }, []);
  const zoomIn = useCallback(() => {
    viewer.current?.viewport.zoomBy(2);
  }, []);
  const fitImage = useCallback(() => {
    viewer.current?.viewport.goHome();
  }, []);
  const toggleMap = useCallback(() => {
    setShowMap((current) => !current);
    if (showMap) return;
    setOpened(null);
    setLoaded(false);
    setTileError(null);
    setSelectedReading(null);
    hasFramedResult.current = false;
  }, [showMap]);
  const fitArea = useCallback(() => {
    if (opened) fit(opened.viewer, home, padding);
  }, [opened, home, padding]);
  const goToArea = useCanvasCallback(() => {
    if (opened && ready?.window) fit(opened.viewer, ready.window, 70);
  });
  const fitControls = useMemo(
    () =>
      area ? (
        <span {...stylex.props(s.group)} onKeyDown={(e) => e.stopPropagation()}>
          <Button
            size="xs"
            variant="ghost"
            disabled={!loaded || !layersInfo}
            onClick={fitArea}
          >
            Fit area
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={!loaded}
            onClick={fitImage}
          >
            Fit page
          </Button>
        </span>
      ) : null,
    [area, fitArea, fitImage, loaded, layersInfo],
  );
  const canStartRegions = Boolean(
    regionEditor?.canEdit && !regionEditor.active,
  );
  const pageCount = info?.page_count ?? 0;
  const activeViewZoom =
    !showMap && opened?.viewer && viewZoom?.viewer === opened.viewer
      ? viewZoom.chrome
      : null;
  const paneSlots = useMemo((): PaneChromeSlots | null => {
    const showImageTools = !showMap;
    const hasPagination =
      editor || (showImageTools && allowPageChange && pageCount > 1);
    const hasZoom = editor || (showImageTools && activeViewZoom !== null);
    const statusText = editor
      ? areaStatus
      : area
        ? `Page ${area.page + 1} · ${areaLabel(area)}`
        : info && showImageTools
          ? `${info.width} × ${info.height}`
          : undefined;
    const showLayers =
      showImageTools &&
      (!editing || editor) &&
      !editingRegions &&
      layerControls;
    const hasViewportBar =
      hasZoom || hasPagination || statusText !== undefined || !!showLayers;
    const hasTools =
      !!area ||
      (canShowMap && !editing) ||
      (showImageTools && diffControl !== undefined) ||
      (showImageTools && error !== null);
    const showEdit = showImageTools && canStartRegions;
    if (!hasTools && !hasViewportBar && !showEdit) return null;
    const pagination = hasPagination
      ? {
          label: t("area.page", { page: page + 1, total: pageCount || "–" }),
          extra: fieldsSlot,
          canPrev: allowPageChange && pageCount > 0 && page > 0,
          canNext: allowPageChange && page + 1 < pageCount,
          onPrev: () => goToPage(page - 1),
          onNext: () => goToPage(page + 1),
        }
      : undefined;
    const zoom = hasZoom
      ? {
          percent: activeViewZoom?.percent,
          canFit: !!opened,
          canZoomOut: !!activeViewZoom?.canZoomOut,
          canZoomIn: !!activeViewZoom?.canZoomIn,
          onZoomOut: zoomOut,
          onZoomIn: zoomIn,
          onFit: fitArea,
        }
      : undefined;
    return {
      editorActions: showEdit
        ? {
            kind: "start",
            label: t("stage.editor.editRegions"),
            disabled: !loaded,
            onEdit: startRegionEdit,
          }
        : undefined,
      headerTools: hasTools ? (
        <>
          {showImageTools && fitControls}
          {canShowMap && !editing ? (
            <IconButton
              size="xs"
              label={showMap ? "Show image" : "Show map"}
              onClick={toggleMap}
            >
              {showMap ? <ImageIcon size={14} /> : <MapIcon size={14} />}
            </IconButton>
          ) : null}
          {showImageTools && diffControl ? (
            <IconButton
              size="xs"
              label={diffControl.pressed ? "Hide changes" : "Show changes"}
              pressed={diffControl.pressed}
              onClick={diffControl.onToggle}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <Diff size={14} />
            </IconButton>
          ) : null}
          {showImageTools && error ? (
            <IconButton size="xs" label="Retry image" onClick={retryImage}>
              <RotateCw size={14} />
            </IconButton>
          ) : null}
        </>
      ) : undefined,
      viewportBar: hasViewportBar
        ? {
            zoom,
            pagination,
            statusText,
            onEscape: editor ? cancel : undefined,
            trailing:
              showLayers || editor ? (
                <>
                  {showLayers && (
                    <TiffLayers
                      controls={layerControls}
                      pane
                      onEscape={editor ? cancel : undefined}
                    />
                  )}
                  {editor && (
                    <Button
                      size="xs"
                      variant="ghost"
                      disabled={!opened || !hasSelection}
                      onClick={goToArea}
                    >
                      {t("area.go")}
                    </Button>
                  )}
                </>
              ) : undefined,
          }
        : null,
    };
  }, [
    area,
    fitControls,
    activeViewZoom,
    allowPageChange,
    canShowMap,
    canStartRegions,
    diffControl,
    editing,
    editingRegions,
    error,
    fitArea,
    editor,
    areaStatus,
    fieldsSlot,
    hasSelection,
    goToArea,
    cancel,
    opened,
    goToPage,
    info,
    loaded,
    page,
    pageCount,
    retryImage,
    layerControls,
    showMap,
    startRegionEdit,
    toggleMap,
    zoomIn,
    zoomOut,
  ]);
  const inPane = usePaneChrome(paneSlots);
  useEffect(() => {
    const osd = opened?.viewer;
    if (!inPane || !osd || showMap) {
      return;
    }
    const publish = () => {
      let next: TiffZoomChrome | null = null;
      try {
        next = readTiffZoom(osd);
      } catch {
        next = null;
      }
      setViewZoom((current) => {
        if (!next) return current?.viewer === osd ? null : current;
        if (current?.viewer === osd && sameTiffZoom(current.chrome, next)) {
          return current;
        }
        return { viewer: osd, chrome: next };
      });
    };
    osd.addHandler("zoom", publish);
    osd.addHandler("open", publish);
    publish();
    return () => {
      osd.removeHandler("zoom", publish);
      osd.removeHandler("open", publish);
    };
  }, [inPane, opened, showMap]);

  const message =
    error ?? (loaded ? (outdatedNotice ?? overlay?.notice) : "Loading image…");

  const readingShown =
    !showMap &&
    loaded &&
    !error &&
    !editingRegions &&
    !outdated &&
    selectedReading !== null &&
    selectedReading.overlay === overlay;
  const belowLayers = !!layerControls && !inPane;

  const root = stylex.props(s.root);
  const viewport = stylex.props(s.viewport);
  const status = stylex.props(
    s.status,
    !!layerControls && !inPane && s.belowLayers,
  );
  const controls = stylex.props(s.controls);
  const top = stylex.props(s.controls, s.topControls);
  return (
    <section
      aria-label={`${name} scan`}
      className={`nodrag nopan nowheel ${root.className ?? ""}`}
      style={root.style}
      onKeyDown={(event) => {
        if (event.key === "Escape" && selectedReading && !editingRegions) {
          // The reading was dismissed by this view, so the keypress must not
          // reach the fullscreen modal around it and close it.
          event.stopPropagation();
          setSelectedReading(null);
        }
        if (editing && !editingRegions && event.key === "Escape") {
          event.stopPropagation();
          cancel();
        }
      }}
    >
      {!showMap && !loaded && picture && (
        <img /* eslint-disable-line @next/next/no-img-element -- authenticated thumbnail */
          hidden={!!bounds}
          src={picture}
          alt={name}
          {...stylex.props(s.thumbnail)}
          style={{ padding, boxSizing: "border-box" }}
          onLoad={() => setThumbnailReady(true)}
          onError={() => setThumbnailReady(true)}
        />
      )}
      {showMap ? (
        <div
          key="map"
          ref={host}
          {...mapInteractionProps(
            inPane
              ? stylex.props(s.viewport)
              : stylex.props(s.viewport, s.mapViewport),
          )}
        >
          <GeoMapArtifactRenderer
            artifact={{ artifact_id: artifactId }}
            mode="map"
            autoLoad
            availableHeight={mapHeight}
          />
        </div>
      ) : (
        <div
          key="image"
          ref={host}
          data-tiff-viewport
          data-page={page}
          className={viewport.className}
          style={{ ...viewport.style, zIndex: 0 }}
        />
      )}
      {/* The scan's live tiles have not drawn yet: the loading shine crosses
          the page over its thumbnail until the first tile arrives. */}
      {!showMap && !loaded && !error ? <PlateShine /> : null}
      {!showMap &&
        opened &&
        info &&
        loaded &&
        regionState &&
        regionDispatch && (
          <>
            <TiffRegionsEditOverlay
              viewer={opened.viewer}
              PixelPoint={opened.Point}
              pageSize={info}
              state={regionState}
              dispatch={regionDispatch}
            />
            {regionEditor?.renderControls?.({
              shortcutsActive,
              view: {
                viewer: opened.viewer,
                PixelPoint: opened.Point,
                size: info,
              },
            })}
          </>
        )}
      {!showMap && previewPolygons && opened && info && !editingRegions ? (
        <LivePreviewOverlayLayer
          viewer={opened.viewer}
          size={info}
          polygons={previewPolygons}
        />
      ) : null}
      {!showMap && opened && info && !editingRegions && (
        <>
          {areaSession ? (
            <>
              <TiffAreaOverlay
                viewer={opened.viewer}
                PixelPoint={opened.Point}
                size={info}
                session={areaSession}
              />
              {editor && ready && picture && (
                <AreaMiniMap
                  viewer={opened.viewer}
                  PixelPoint={opened.Point}
                  size={info}
                  frame={ready.frame}
                  area={ready.window}
                  src={picture}
                />
              )}
            </>
          ) : (
            area?.page === page && (
              <TiffAreaOverlay
                viewer={opened.viewer}
                PixelPoint={opened.Point}
                size={info}
                area={area}
              />
            )
          )}
        </>
      )}
      {readingShown && (
        <div
          role="status"
          {...stylex.props(
            s.reading,
            belowLayers && s.belowLayers,
            !!diffControl?.pressed && s.multiline,
          )}
        >
          {selectedReading?.text}
        </div>
      )}
      {!showMap && diffControl?.pressed && !readingShown ? (
        <div
          role="status"
          data-tiff-diff-legend
          {...stylex.props(
            s.diffLegend,
            !!message && s.diffLegendBelowStatus,
            belowLayers && s.diffLegendBelowLayers,
            !!message && belowLayers && s.diffLegendBelowBoth,
          )}
        >
          {diffControl.status === "ready" && diffControl.summary ? (
            <>
              <span {...stylex.props(s.addedText)}>
                +{diffControl.summary.added} added
              </span>
              <span {...stylex.props(s.changedText)}>
                ~{diffControl.summary.modified} changed
              </span>
              <span {...stylex.props(s.removedText)}>
                −{diffControl.summary.deleted} removed
              </span>
            </>
          ) : diffControl.status === "error" ? (
            "Changes unavailable"
          ) : (
            "Comparing…"
          )}
        </div>
      ) : null}
      {area && info && !withinPage(area, info) ? (
        <div role="alert" {...stylex.props(s.status)}>
          This area extends beyond the TIFF page.
        </div>
      ) : null}
      {!showMap && message ? (
        <div
          role="status"
          className={status.className}
          style={{ ...status.style, zIndex: 2 }}
        >
          {message}
        </div>
      ) : null}
      {!inPane && !showMap && !editingRegions && !editing && layerControls && (
        <div
          className={`nodrag nopan ${top.className}`}
          style={top.style}
          onKeyDown={(event) => event.stopPropagation()}
        >
          <TiffLayers controls={layerControls} />
        </div>
      )}
      {inPane ? null : (
        <div
          className={`nodrag nopan ${controls.className}`}
          style={controls.style}
          onKeyDown={(event) => event.stopPropagation()}
          onPointerDown={(event) => event.stopPropagation()}
        >
          {canShowMap && (
            <IconButton
              size="2xs"
              label={showMap ? "Show image" : "Show map"}
              className="nodrag nopan"
              onClick={toggleMap}
            >
              {showMap ? <ImageIcon size={14} /> : <MapIcon size={14} />}
            </IconButton>
          )}
          {onRequestOpenInStage ? (
            <IconButton
              size="2xs"
              label="Open in view"
              className="nodrag nopan"
              onClick={onRequestOpenInStage}
            >
              <Maximize2 size={14} />
            </IconButton>
          ) : null}
          {!showMap && diffControl ? (
            <IconButton
              size="2xs"
              label={diffControl.pressed ? "Hide changes" : "Show changes"}
              pressed={diffControl.pressed}
              className="nodrag nopan"
              onClick={diffControl.onToggle}
              onKeyDown={(event) => event.stopPropagation()}
            >
              <Diff size={14} />
            </IconButton>
          ) : null}
          {!showMap && (
            <>
              <span {...stylex.props(s.group)}>
                <IconButton size="2xs" label="Zoom out" onClick={zoomOut}>
                  <Minus size={14} />
                </IconButton>
                <IconButton size="2xs" label="Fit image" onClick={fitArea}>
                  <Maximize size={14} />
                </IconButton>
                <IconButton size="2xs" label="Zoom in" onClick={zoomIn}>
                  <Plus size={14} />
                </IconButton>
              </span>
              {regionEditor?.canEdit && !regionEditor.active && (
                <IconButton
                  size="2xs"
                  label={t("stage.editor.editRegions")}
                  disabled={!loaded}
                  onClick={regionEditor.onStartEdit}
                >
                  <Pencil size={14} />
                </IconButton>
              )}
              {fitControls}
              {allowPageChange && info && info.page_count > 1 && (
                <span {...stylex.props(s.group)}>
                  <IconButton
                    size="2xs"
                    label="Previous page"
                    disabled={page === 0}
                    onClick={() => onPage(page - 1)}
                  >
                    <ChevronLeft size={14} />
                  </IconButton>
                  <span>
                    Page {page + 1} of {info.page_count}
                  </span>
                  <IconButton
                    size="2xs"
                    label="Next page"
                    disabled={page + 1 === info.page_count}
                    onClick={() => onPage(page + 1)}
                  >
                    <ChevronRight size={14} />
                  </IconButton>
                </span>
              )}
              {error && (
                <IconButton size="2xs" label="Retry image" onClick={onRetry}>
                  <RotateCw size={14} />
                </IconButton>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}
