import { useAreaCamera, type AreaViewer } from "./use-area-camera";
import type { TiffWindow } from "./tiff-window";
import { tokens } from "@/lib/stylex/tokens.stylex";

export function AreaMiniMap(
  props: AreaViewer & {
    frame: TiffWindow;
    area: TiffWindow | null;
    src: string;
  },
) {
  const { viewer, PixelPoint, frame: f, area, src } = props;
  const camera = useAreaCamera(props);
  const image = viewer.world.getItemAt(0);
  if (
    !camera ||
    !image ||
    camera.scale <=
      1.25 *
        Math.min((camera.width - 48) / f.width, (camera.height - 48) / f.height)
  )
    return null;
  const view = image.viewportToImageRectangle(viewer.viewport.getBounds(true));
  const scale = Math.min(104 / f.width, 139 / f.height);
  function center(e: React.PointerEvent<SVGSVGElement>) {
    e.stopPropagation();
    const rect = e.currentTarget.getBoundingClientRect();
    const point = new PixelPoint(
      f.col + ((e.clientX - rect.left) * f.width) / rect.width,
      f.row + ((e.clientY - rect.top) * f.height) / rect.height,
    );
    viewer.viewport.panTo(image.imageToViewportCoordinates(point), true);
    viewer.viewport.applyConstraints(true);
  }
  return (
    <svg
      aria-hidden="true"
      focusable="false"
      style={{
        position: "absolute",
        bottom: 12,
        right: 12,
        zIndex: 3,
        touchAction: "none",
        cursor: "pointer",
        background: tokens.colorSurface,
        outline: `1px solid ${tokens.colorBorder}`,
      }}
      width={f.width * scale}
      height={f.height * scale}
      viewBox={`${f.col} ${f.row} ${f.width} ${f.height}`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        center(e);
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) center(e);
      }}
    >
      <image
        href={src}
        x={f.col}
        y={f.row}
        width={f.width}
        height={f.height}
        preserveAspectRatio="none"
      />
      {area && (
        <rect
          x={area.col}
          y={area.row}
          width={area.width}
          height={area.height}
          fill="none"
          stroke={tokens.colorInfo}
          strokeWidth={2}
          vectorEffect="non-scaling-stroke"
        />
      )}
      <rect
        x={view.x}
        y={view.y}
        width={view.width}
        height={view.height}
        fill="none"
        stroke="white"
        strokeWidth={1.5}
        vectorEffect="non-scaling-stroke"
      />
    </svg>
  );
}
