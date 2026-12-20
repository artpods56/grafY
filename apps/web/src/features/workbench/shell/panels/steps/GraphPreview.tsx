import * as stylex from "@stylexjs/stylex";

import { tokens } from "@/lib/stylex/tokens.stylex";

import type { GraphOutlineGroup } from "./graph-outline";
import type { StepsModel } from "./steps-model";

const s = stylex.create({
  preview: {
    width: "76px",
    height: "40px",
    flexShrink: 0,
    color: tokens.colorMuted,
  },
  wire: { color: tokens.colorSubtle },
  node: { fill: tokens.colorSurfaceRaised, stroke: tokens.colorMuted },
  selected: { fill: tokens.colorAccentSoft, stroke: tokens.colorAccent },
});

const WIDTH = 84;
const HEIGHT = 44;

/** Keep the actual canvas arrangement, scaled to a small, fixed drawing area.
 * All group members stay in view when the step list is filtered. */
export function GraphPreview({
  section,
  nodes,
  selected,
}: {
  readonly section: GraphOutlineGroup;
  readonly nodes: StepsModel["nodes"];
  readonly selected: ReadonlySet<string>;
}) {
  const members = section.graph.nodeIds.flatMap((id) => nodes?.get(id) ?? []);
  if (!members.length) return null;
  let left = Infinity,
    right = -Infinity,
    top = Infinity,
    bottom = -Infinity;
  for (const {
    position: { x, y },
  } of members) {
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  const scale = Math.min(
    (WIDTH - 16) / Math.max(1, right - left),
    (HEIGHT - 12) / Math.max(1, bottom - top),
  );
  const points = new Map(
    members.map(({ id, position: { x, y } }) => [
      id,
      {
        x: WIDTH / 2 + (x - (left + right) / 2) * scale,
        y: HEIGHT / 2 + (y - (top + bottom) / 2) * scale,
      },
    ]),
  );
  const size = Math.max(2, Math.min(6, 18 / Math.sqrt(members.length)));
  return (
    <svg
      data-graph-preview={section.graph.id}
      aria-hidden="true"
      viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
      {...stylex.props(s.preview)}
    >
      <g fill="none" stroke="currentColor" {...stylex.props(s.wire)}>
        {section.edges.map(({ source, target }, i) => {
          const a = points.get(source);
          const b = points.get(target);
          if (!a || !b) return null;
          const mid = (a.x + b.x) / 2;
          return (
            <path
              key={i}
              d={`M${a.x} ${a.y} C${mid} ${a.y} ${mid} ${b.y} ${b.x} ${b.y}`}
            />
          );
        })}
      </g>
      <g>
        {Array.from(points, ([id, point]) => (
          <rect
            key={id}
            x={point.x - size}
            y={point.y - size * 0.6}
            width={size * 2}
            height={size * 1.2}
            rx={1.5}
            {...stylex.props(s.node, selected.has(id) && s.selected)}
          />
        ))}
      </g>
    </svg>
  );
}
