import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ImageInfo } from "@/lib/api/contract";
import { imageTileUrl } from "@/lib/api/images";
import type { PageRect } from "./tiff-text-card-preview";

// Choose a pyramid level with at most 512 pixels on the long side (before
// tile rounding). Tile positions stay fractional for non-aligned windows.
export function previewTiles(info: ImageInfo, rect: PageRect) {
  if (
    rect.x < 0 ||
    rect.y < 0 ||
    rect.x + rect.width > info.width ||
    rect.y + rect.height > info.height
  )
    throw new RangeError("Window outside page");
  const down = Math.max(
    0,
    Math.ceil(Math.log2(Math.max(rect.width, rect.height) / 512)),
  );
  const z = Math.max(info.min_level, info.max_level - down);
  const scale = 2 ** (info.max_level - z);
  const span = info.tile_size * scale;
  const tiles = [];
  for (
    let y = Math.floor(rect.y / span);
    y * span < rect.y + rect.height;
    y++
  ) {
    for (
      let x = Math.floor(rect.x / span);
      x * span < rect.x + rect.width;
      x++
    ) {
      tiles.push({
        z,
        x,
        y,
        left: (x * span - rect.x) / scale,
        top: (y * span - rect.y) / scale,
      });
    }
  }
  return { tiles, scale };
}

export function visiblePixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
) {
  let left = width,
    top = height,
    right = -1,
    bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!data[4 * (y * width + x) + 3]) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = y;
    }
  }
  if (right < 0) return { x: 0, y: 0, width, height };
  return { x: left, y: top, width: right - left + 1, height: bottom - top + 1 };
}

type Source =
  | { url: string; rect?: PageRect }
  | { path: string; page: number; info: ImageInfo; rect: PageRect };

export function TiffWindowPreview({
  source,
  alt,
  children,
}: {
  source: Source;
  alt: string;
  children?: (picture: PageRect) => ReactNode;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [picture, setPicture] = useState<PageRect>();
  const [failed, setFailed] = useState(false);
  const url = "url" in source ? source.url : null;
  const tiled = "info" in source ? source : null;
  const { path, page, info } = tiled ?? {};
  const { x, y, width, height } = source.rect ?? {};
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    let disposed = false;
    const load = async (src: string) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;
    };
    async function paint(target: HTMLCanvasElement) {
      const buffer = document.createElement("canvas");
      const ctx = buffer.getContext("2d");
      if (!ctx) return;
      let scaleX = 1,
        scaleY = 1;
      if (url) {
        const image = await load(url);
        buffer.width = image.naturalWidth;
        buffer.height = image.naturalHeight;
        ctx.drawImage(image, 0, 0);
        if (width && height) {
          scaleX = width / buffer.width;
          scaleY = height / buffer.height;
        }
      } else if (
        info &&
        path &&
        page !== undefined &&
        x !== undefined &&
        y !== undefined &&
        width &&
        height
      ) {
        const plan = previewTiles(info, { x, y, width, height });
        scaleX = scaleY = plan.scale;
        buffer.width = Math.ceil(width / scaleX);
        buffer.height = Math.ceil(height / scaleY);
        await Promise.all(
          plan.tiles.map(async ({ z, x, y, left, top }) => {
            const image = await load(
              imageTileUrl(path, page, {
                z,
                x,
                y,
                extension: info.tile_format,
              }),
            );
            if (!disposed) ctx.drawImage(image, left, top);
          }),
        );
      } else return;
      if (disposed) return;
      const pixels = ctx.getImageData(0, 0, buffer.width, buffer.height);
      const crop = visiblePixels(pixels.data, buffer.width, buffer.height);
      target.width = crop.width;
      target.height = crop.height;
      target.getContext("2d")?.putImageData(pixels, -crop.x, -crop.y);
      setPicture({
        x: (x ?? 0) + crop.x * scaleX,
        y: (y ?? 0) + crop.y * scaleY,
        width: crop.width * scaleX,
        height: crop.height * scaleY,
      });
    }
    void paint(target).catch(() => {
      if (!disposed) setFailed(true);
    });
    return () => {
      disposed = true;
    };
  }, [url, path, page, info, x, y, width, height]);
  if (failed) return <span>Preview unavailable</span>;
  return (
    <>
      <canvas
        ref={canvas}
        role="img"
        aria-label={alt}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
          objectFit: source.rect ? "cover" : "contain",
          pointerEvents: "none",
        }}
      />
      {picture && children?.(picture)}
    </>
  );
}
