import { polygonArea, polygonPerimeter, convexHull } from "./tiff-polygon";
import type { PixelPoint, PixelPolygon, PixelPolyline } from "./tiff-polygon";
export type { PixelPoint, PixelPolygon, PixelPolyline } from "./tiff-polygon";

export const svgNamespace = "http://www.w3.org/2000/svg";

const EPSILON = 1e-9;

type OrientedBox = {
  readonly center: PixelPoint;
  readonly major: PixelPoint;
  readonly minor: PixelPoint;
  readonly halfMajor: number;
  readonly halfMinor: number;
  readonly width: number;
  readonly height: number;
  readonly degrees: number;
};

type ReadingPlacement = {
  readonly x: number;
  readonly y: number;
  readonly degrees: number;
  readonly thickness: number;
  readonly centered: boolean;
};

function orientAxis(dx: number, dy: number): PixelPoint {
  const length = Math.hypot(dx, dy);
  if (length <= EPSILON) return [1, 0];
  const ux = dx / length;
  const uy = dy / length;
  if (Math.abs(ux) < EPSILON) return [0, 1];
  return ux < 0 ? [-ux, -uy] : [ux, uy];
}

function dot(a: PixelPoint, b: PixelPoint): number {
  return a[0] * b[0] + a[1] * b[1];
}

function boxAlongAxis(
  hull: readonly PixelPoint[],
  axis: PixelPoint,
): OrientedBox {
  const first = orientAxis(axis[0], axis[1]);
  const second = orientAxis(-first[1], first[0]);
  let minFirst = Number.POSITIVE_INFINITY;
  let maxFirst = Number.NEGATIVE_INFINITY;
  let minSecond = Number.POSITIVE_INFINITY;
  let maxSecond = Number.NEGATIVE_INFINITY;
  for (const pt of hull) {
    const u = dot(pt, first);
    const v = dot(pt, second);
    if (u < minFirst) minFirst = u;
    if (u > maxFirst) maxFirst = u;
    if (v < minSecond) minSecond = v;
    if (v > maxSecond) maxSecond = v;
  }
  const firstSpan = maxFirst - minFirst;
  const secondSpan = maxSecond - minSecond;
  const major =
    Math.abs(firstSpan - secondSpan) <=
    EPSILON * Math.max(firstSpan, secondSpan)
      ? first[0] >= second[0]
        ? first
        : second
      : firstSpan > secondSpan
        ? first
        : second;
  const minor: PixelPoint = [-major[1], major[0]];

  let minU = Number.POSITIVE_INFINITY;
  let maxU = Number.NEGATIVE_INFINITY;
  let minV = Number.POSITIVE_INFINITY;
  let maxV = Number.NEGATIVE_INFINITY;
  for (const pt of hull) {
    const u = dot(pt, major);
    const v = dot(pt, minor);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }
  const uCenter = (minU + maxU) / 2;
  const vCenter = (minV + maxV) / 2;
  const width = maxU - minU;
  const height = maxV - minV;
  return {
    center: [
      uCenter * major[0] + vCenter * minor[0],
      uCenter * major[1] + vCenter * minor[1],
    ],
    major,
    minor,
    halfMajor: width / 2,
    halfMinor: height / 2,
    width,
    height,
    degrees: (Math.atan2(major[1], major[0]) * 180) / Math.PI,
  };
}

function minimumOrientedBox(points: PixelPolygon): OrientedBox | null {
  const hull = convexHull(points);
  if (hull.length < 3) return null;
  let best: OrientedBox | null = null;
  let bestArea = Number.POSITIVE_INFINITY;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    if (!a || !b) continue;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    if (Math.hypot(dx, dy) <= EPSILON) continue;
    const candidate = boxAlongAxis(hull, [dx, dy]);
    const area = candidate.width * candidate.height;
    if (area < bestArea * (1 - EPSILON)) {
      bestArea = area;
      best = candidate;
    }
  }
  return best;
}

function toPage(box: OrientedBox, u: number, v: number): PixelPoint {
  return [
    box.center[0] + u * box.major[0] + v * box.minor[0],
    box.center[1] + u * box.major[1] + v * box.minor[1],
  ];
}

function ribbonThickness(
  points: PixelPolygon,
  box: OrientedBox,
  solidity: number,
  centerline?: PixelPolyline | null,
): number {
  const area = polygonArea(points);
  if (centerline && centerline.length >= 2) {
    let length = 0;
    for (let i = 0; i + 1 < centerline.length; i += 1) {
      const a = centerline[i];
      const b = centerline[i + 1];
      if (a && b) length += Math.hypot(b[0] - a[0], b[1] - a[1]);
    }
    if (length > EPSILON && area > EPSILON) {
      return Math.min(box.height, area / length);
    }
  }
  if (solidity >= 0.9 && points.length <= 5) return box.height;
  const perimeter = polygonPerimeter(points);
  if (perimeter <= EPSILON || area <= EPSILON) return box.height;
  const halfP = perimeter / 2;
  const disc = Math.max(0, halfP * halfP - 4 * area);
  const quadH = (halfP - Math.sqrt(disc)) / 2;
  const floorH = (2 * area) / perimeter;
  return Math.min(box.height, Math.max(quadH, floorH));
}

function pointAtDistance(
  ordered: readonly PixelPoint[],
  lengths: readonly number[],
  distance: number,
): PixelPoint {
  const total = lengths[lengths.length - 1] ?? 0;
  const clamped = Math.min(Math.max(0, distance), total);
  for (let i = 0; i + 1 < lengths.length; i += 1) {
    const startLen = lengths[i] ?? 0;
    const endLen = lengths[i + 1] ?? total;
    if (clamped <= endLen || i + 2 === lengths.length) {
      const a = ordered[i];
      const b = ordered[i + 1];
      if (!a || !b) break;
      const segLen = endLen - startLen;
      const share = segLen > EPSILON ? (clamped - startLen) / segLen : 0;
      return [a[0] + share * (b[0] - a[0]), a[1] + share * (b[1] - a[1])];
    }
  }
  return ordered[ordered.length - 1] ?? [0, 0];
}

function centerlineAnchor(
  centerline: PixelPolyline,
  thickness: number,
): ReadingPlacement | null {
  if (centerline.length < 2) return null;
  const first = centerline[0];
  const last = centerline[centerline.length - 1];
  if (!first || !last) return null;
  const ordered = (
    Math.abs(last[0] - first[0]) <= 0.05 * Math.abs(last[1] - first[1])
      ? last[1] < first[1]
      : last[0] < first[0]
  )
    ? [...centerline].reverse()
    : centerline;

  const lengths: number[] = [0];
  for (let i = 0; i + 1 < ordered.length; i += 1) {
    const a = ordered[i];
    const b = ordered[i + 1];
    if (!a || !b) continue;
    lengths.push(
      (lengths[lengths.length - 1] ?? 0) + Math.hypot(b[0] - a[0], b[1] - a[1]),
    );
  }
  const total = lengths[lengths.length - 1] ?? 0;
  if (total <= EPSILON) return null;

  const target = total / 2;
  const eps = Math.min(total * 0.05, 8);
  const [midX, midY] = pointAtDistance(ordered, lengths, target);
  const before = pointAtDistance(ordered, lengths, target - eps);
  const after = pointAtDistance(ordered, lengths, target + eps);
  // The axis is already ordered. Flipping the local tangent by its x sign
  // would turn a near-vertical S-shaped label upside down.
  const dx = after[0] - before[0],
    dy = after[1] - before[1];
  const span = Math.hypot(dx, dy);
  if (span <= EPSILON) return null;
  const tangent: PixelPoint = [dx / span, dy / span];
  const normal: PixelPoint = [-tangent[1], tangent[0]];
  const lift = thickness * 0.55;
  return {
    x: midX - normal[0] * lift,
    y: midY - normal[1] * lift,
    degrees: (Math.atan2(tangent[1], tangent[0]) * 180) / Math.PI,
    thickness,
    centered: true,
  };
}

function quadEdgePlacement(points: PixelPolygon): ReadingPlacement | null {
  type Edge = {
    readonly x: number;
    readonly y: number;
    readonly run: number;
    readonly rise: number;
    readonly span: number;
  };
  const edges: Edge[] = [];
  for (let i = 0; i < points.length; i += 1) {
    const from = points[i];
    const to = points[(i + 1) % points.length];
    if (!from || !to) continue;
    const reversed = to[0] < from[0] || (to[0] === from[0] && to[1] < from[1]);
    const start = reversed ? to : from;
    const end = reversed ? from : to;
    edges.push({
      x: start[0],
      y: start[1],
      run: end[0] - start[0],
      rise: end[1] - start[1],
      span: Math.hypot(end[0] - start[0], end[1] - start[1]),
    });
  }
  let longest: Edge | null = null;
  for (const edge of edges) {
    if (!longest || edge.span > longest.span) longest = edge;
  }
  if (!longest || longest.span <= EPSILON) return null;
  let baseline = longest;
  for (const edge of edges) {
    if (edge.span < longest.span * 0.9) continue;
    if (edge.y < baseline.y) baseline = edge;
  }
  const along = baseline.run / baseline.span;
  const across = baseline.rise / baseline.span;
  let depth = 0;
  for (const [x, y] of points) {
    const down = (x - baseline.x) * -across + (y - baseline.y) * along;
    if (down > depth) depth = down;
  }
  return {
    x: baseline.x,
    y: baseline.y,
    degrees: (Math.atan2(baseline.rise, baseline.run) * 180) / Math.PI,
    thickness: depth,
    centered: false,
  };
}

/**
 * Placement of a reading label in page pixels for both straight boxes and
 * multi-vertex curved ribbons.
 */
function readingPlacement(
  points: PixelPolygon,
  centerline?: PixelPolyline | null,
): ReadingPlacement | null {
  if (points.length < 3) return null;
  const box = minimumOrientedBox(points);
  if (!box) return null;

  const hull = convexHull(points);
  const hullArea = polygonArea(hull);
  const area = polygonArea(points);
  const solidity = hullArea > EPSILON ? Math.min(1, area / hullArea) : 1;
  const thickness = ribbonThickness(points, box, solidity, centerline);

  if (centerline && centerline.length >= 2) {
    const anchored = centerlineAnchor(centerline, thickness);
    if (anchored) return anchored;
  }

  const curvedOrMulti = solidity < 0.88 || points.length > 4;
  if (curvedOrMulti) {
    const [x, y] = toPage(box, 0, -box.halfMinor);
    return {
      x,
      y,
      degrees: box.degrees,
      thickness,
      centered: true,
    };
  }

  return quadEdgePlacement(points);
}

export function readingLabel(
  points: PixelPolygon,
  reading: string | null | undefined,
  centerline?: PixelPolyline | null,
): SVGTextElement | null {
  const text = reading?.trim();
  if (!text) return null;
  const placement = readingPlacement(points, centerline);
  if (!placement) return null;
  const { x, y, degrees, thickness, centered } = placement;
  const label = document.createElementNS(svgNamespace, "text");
  label.textContent = text;
  label.setAttribute("x", String(x));
  label.setAttribute("y", String(y));
  label.setAttribute("fill", "darkorange");
  // Size from curve-aware ribbon thickness instead of full bounding-box depth,
  // so curved multi-vertex map labels stay crisp notes rather than oversized text.
  label.setAttribute("font-size", String(Math.max(4, thickness * 0.4)));
  label.setAttribute("dominant-baseline", "auto");
  if (centered) {
    label.setAttribute("text-anchor", "middle");
  }
  if (Math.abs(degrees) >= 0.01) {
    label.setAttribute(
      "transform",
      `rotate(${Number(degrees.toFixed(2))} ${x} ${y})`,
    );
  }
  label.style.pointerEvents = "none";
  return label;
}
