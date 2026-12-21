import { formatCount, t } from "@/lib/i18n";
type Size = { width: number; height: number };
export const SINGLE_CROP_MAX_PIXELS = 1_000_000;
export const exceedsSingleCropLimit = (window: Size) =>
  window.width > Math.floor(SINGLE_CROP_MAX_PIXELS / window.height);
export const pixelCount = (area: Size) => area.width * area.height;
export const numberLabel = formatCount;
export function areaLabel(w: Size) {
  return t("preflight.area", {
    width: w.width,
    height: w.height,
    count: pixelCount(w),
  });
}
export function singleCropError(w: Size) {
  return t("preflight.singleCrop", { pixels: numberLabel(pixelCount(w)) });
}
