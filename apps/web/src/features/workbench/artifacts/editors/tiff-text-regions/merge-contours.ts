import { union } from "polyclip-ts";

import {
  convexHull,
  polygonArea,
  polygonPerimeter,
  type PixelPoint,
  type PixelPolygon,
} from "../../tiff-polygon";

function bridge(
  parts: PixelPolygon[],
  radius: number,
): [number, number][] | null {
  const first = parts[0];
  if (!first) return null;
  let gap = Infinity;
  let pair: PixelPoint[] = [];
  for (const part of parts.slice(1)) {
    for (const a of first) {
      for (const b of part) {
        const distance = Math.hypot(a[0] - b[0], a[1] - b[1]);
        if (distance < gap) {
          gap = distance;
          pair = [a, b];
        }
      }
    }
  }
  // Extend into both parts. Merely touching an endpoint could leave them disconnected.
  const corners: PixelPoint[] = [];
  for (const [x, y] of pair) {
    for (const dx of [-radius, radius]) {
      for (const dy of [-radius, radius]) corners.push([x + dx, y + dy]);
    }
  }
  return convexHull(corners).map(([x, y]) => [x, y]);
}

/** A region stores one exterior ring. Refuse holes and incomplete unions. */
export function mergeContours(inputs: PixelPolygon[]): PixelPolygon | null {
  if (inputs.some((p) => polygonArea(p) === 0)) return null;
  const rings = inputs.map((p) => p.map(([x, y]): [number, number] => [x, y]));
  const all = inputs.flat();
  try {
    let parts = union(rings.map((ring) => [ring]));
    if (!parts.length) return null;
    const curved = inputs.some(
      (p) => polygonArea(p) < 0.85 * polygonArea(convexHull(p)),
    );
    if (parts.length > 1 && !curved) {
      const hull = convexHull(all);
      return hull.length <= 512 ? hull : null;
    }
    if (parts.length > 1) {
      const radius = Math.max(
        1,
        Math.min(
          ...inputs.map((p) => (0.8 * polygonArea(p)) / polygonPerimeter(p)),
        ),
      );
      const xs = all.map(([x]) => x),
        ys = all.map(([, y]) => y);
      const left = Math.min(...xs),
        right = Math.max(...xs),
        top = Math.min(...ys),
        bottom = Math.max(...ys);
      while (parts.length > 1) {
        const connector = bridge(
          parts.flatMap((part) => part.slice(0, 1)),
          radius,
        );
        if (!connector) return null;
        const clipped = connector.map(([x, y]): [number, number] => [
          Math.min(right, Math.max(left, x)),
          Math.min(bottom, Math.max(top, y)),
        ]);
        const joined = union(parts, [clipped]);
        if (joined.length >= parts.length) return null;
        parts = joined;
      }
    }
    const part = parts[0];
    if (part?.length !== 1) return null;
    const contour = part[0]?.slice(0, -1);
    return contour && contour.length >= 3 && contour.length <= 512
      ? contour
      : null;
  } catch {
    // Invalid hand-drawn polygons leave the editor selection and history intact.
    return null;
  }
}
