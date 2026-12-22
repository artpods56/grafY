import type { ImageInfo } from "@/lib/api/contract";
import {
  wholePage,
  withinPage,
  type Size,
  type TiffWindow,
} from "./tiff-window";

export function visibleFrame(
  info: ImageInfo,
  page: number,
  window?: TiffWindow | null,
): TiffWindow {
  if (info.frame) return { ...info.frame, page };
  if (window?.page === page && withinPage(window, info)) return window;
  return wholePage(page, info);
}
export function visibleExtent(info: ImageInfo, page: number): TiffWindow {
  return info.extent ? { ...info.extent, page } : wholePage(page, info);
}
export function sameArea(a: TiffWindow, b: TiffWindow) {
  return (
    a.page === b.page &&
    a.col === b.col &&
    a.row === b.row &&
    a.width === b.width &&
    a.height === b.height
  );
}
export function paddedArea(area: TiffWindow, surface: Size, pad: number) {
  const scale = Math.min(
    Math.max(1, surface.width - 2 * pad) / area.width,
    Math.max(1, surface.height - 2 * pad) / area.height,
  );
  const gap = pad / scale;
  return {
    x: area.col - gap,
    y: area.row - gap,
    width: area.width + 2 * gap,
    height: area.height + 2 * gap,
  };
}
