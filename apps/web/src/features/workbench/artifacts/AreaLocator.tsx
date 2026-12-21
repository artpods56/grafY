import * as stylex from "@stylexjs/stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { t } from "@/lib/i18n";
import type { ImageInfo } from "@/lib/api/contract";
import { imageThumbnailUrl, imagePath } from "@/lib/api/images";
import { sameArea, visibleExtent, visibleFrame } from "./image-frame";
import { numberLabel, type TiffWindow } from "./tiff-window";

const s = stylex.create({
  locator: {
    position: "absolute",
    bottom: 6,
    right: 6,
    pointerEvents: "none",
    border: `1px solid ${tokens.colorBorder}`,
    backgroundColor: tokens.colorSurface,
    display: {
      default: "block",
      "@container (width < 160px) or (height < 110px)": "none",
    },
  },
  edge: { stroke: tokens.colorInfo, fill: "none" },
  invalid: { stroke: tokens.colorDanger },
  dot: { fill: tokens.colorInfo },
});

export function AreaOutline({
  frame: f,
  area: a,
  locator = false,
  invalid = false,
  scale,
}: {
  frame: TiffWindow;
  area: TiffWindow;
  locator?: boolean;
  invalid?: boolean;
  scale?: number;
}) {
  const rect = {
    x: a.col,
    y: a.row,
    width: a.width,
    height: a.height,
    vectorEffect: "non-scaling-stroke",
    strokeDasharray: invalid ? "6 4" : undefined,
  };
  return (
    <>
      <path
        d={`M${f.col} ${f.row}h${f.width}v${f.height}h${-f.width}Z M${a.col} ${a.row}h${a.width}v${a.height}h${-a.width}Z`}
        fillRule="evenodd"
        fill="black"
        opacity={locator ? 0.5 : 0.64}
      />
      <rect
        {...rect}
        stroke="white"
        strokeOpacity={0.85}
        strokeWidth={locator ? 3 : 4.5}
        fill="none"
      />
      <rect
        {...rect}
        {...stylex.props(s.edge, invalid && s.invalid)}
        strokeWidth={locator ? 1.6 : 2}
      />
      {scale && Math.min(a.width, a.height) * scale < 6 ? (
        <circle
          cx={a.col + a.width / 2}
          cy={a.row + a.height / 2}
          r={3.5 / scale}
          {...stylex.props(s.dot)}
        />
      ) : null}
    </>
  );
}

export function AreaLocator({
  workspaceId,
  id,
  page,
  info,
}: {
  workspaceId: string;
  id: string;
  page: number;
  info: ImageInfo;
}) {
  if (!info.frame || !info.extent) return null;
  const e = visibleExtent(info, page),
    f = visibleFrame(info, page);
  if (sameArea(f, e)) return null;
  const scale = Math.min(56 / e.width, 67 / e.height);
  return (
    <div
      {...stylex.props(s.locator)}
      title={t("area.locator", {
        page: page + 1,
        col: numberLabel(f.col),
        row: numberLabel(f.row),
      })}
      data-area-locator=""
      aria-hidden="true"
    >
      <svg
        style={{ display: "block" }}
        width={e.width * scale}
        height={e.height * scale}
        viewBox={`${e.col} ${e.row} ${e.width} ${e.height}`}
      >
        <image
          href={imageThumbnailUrl(imagePath(workspaceId, id), page)}
          x={0}
          y={0}
          width={info.width}
          height={info.height}
          preserveAspectRatio="none"
        />
        <AreaOutline frame={e} area={f} locator />
      </svg>
    </div>
  );
}
