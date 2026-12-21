import { useLayoutEffect, useState } from "react";
import type OpenSeadragon from "openseadragon";
import type { Camera, Size } from "./tiff-window";

export type AreaViewer = {
  viewer: OpenSeadragon.Viewer;
  PixelPoint: typeof OpenSeadragon.Point;
  size: Size;
};

export function useAreaCamera({
  viewer,
  PixelPoint,
  size: { width },
}: AreaViewer) {
  const [camera, setCamera] = useState<Camera | null>(null);
  useLayoutEffect(() => {
    function update() {
      const image = viewer.world.getItemAt(0);
      if (!image) return;
      const { x, y } = image.imageToViewerElementCoordinates(
        new PixelPoint(0, 0),
      );
      const end = image.imageToViewerElementCoordinates(
        new PixelPoint(width, 0),
      );
      const scale = (end.x - x) / width;
      const surface = viewer.viewport.getContainerSize();
      if (!(scale > 0)) return;
      setCamera((old) =>
        old &&
        old.x === x &&
        old.y === y &&
        old.scale === scale &&
        old.width === surface.x &&
        old.height === surface.y
          ? old
          : { x, y, scale, width: surface.x, height: surface.y },
      );
    }
    const events = ["update-viewport", "animation", "resize", "open"] as const;
    events.forEach((event) => viewer.addHandler(event, update));
    update();
    return () => events.forEach((event) => viewer.removeHandler(event, update));
  }, [viewer, PixelPoint, width]);
  return camera;
}
