export type PixelPoint = readonly [number, number];
export type PixelPolygon = readonly PixelPoint[];
export type PixelPolyline = readonly PixelPoint[];

function cross(origin: PixelPoint, a: PixelPoint, b: PixelPoint): number {
  return (
    (a[0] - origin[0]) * (b[1] - origin[1]) -
    (a[1] - origin[1]) * (b[0] - origin[0])
  );
}

export function polygonArea(points: PixelPolygon): number {
  if (points.length < 3) return 0;
  const origin = points[0];
  if (!origin) return 0;
  let doubled = 0;
  for (let i = 1; i + 1 < points.length; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a && b) doubled += cross(origin, a, b);
  }
  return Math.abs(doubled) / 2;
}

export function polygonPerimeter(points: PixelPolygon): number {
  let total = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i];
    const b = points[(i + 1) % points.length];
    if (a && b) total += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return total;
}

export function convexHull(points: PixelPolygon): PixelPoint[] {
  const unique: PixelPoint[] = [];
  const sorted = [...points].sort(([ax, ay], [bx, by]) => ax - bx || ay - by);
  for (const pt of sorted) {
    const prev = unique[unique.length - 1];
    if (prev && prev[0] === pt[0] && prev[1] === pt[1]) continue;
    unique.push(pt);
  }
  if (unique.length <= 2) return unique;

  const half = (ordered: readonly PixelPoint[]): PixelPoint[] => {
    const chain: PixelPoint[] = [];
    for (const pt of ordered) {
      while (chain.length >= 2) {
        const a = chain[chain.length - 2];
        const b = chain[chain.length - 1];
        if (!a || !b || cross(a, b, pt) > 0) break;
        chain.pop();
      }
      chain.push(pt);
    }
    return chain.slice(0, -1);
  };

  return [...half(unique), ...half([...unique].reverse())];
}
