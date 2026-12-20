import { thumbnailContent } from "../../artifacts/tiff-content-bounds";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { ImageInfo } from "@/lib/api/contract";
import { getImageInfo, imageTileUrl } from "@/lib/api/images";
import type { PageRect } from "./tiff-text-card-preview";

// Choose a pyramid level with at most maxEdge pixels on the long side (before
// tile rounding). Tile positions stay fractional for non-aligned windows.
export function previewTiles(info: ImageInfo, rect: PageRect, maxEdge = 512) {
  if (
    rect.x < 0 ||
    rect.y < 0 ||
    rect.x + rect.width > info.width ||
    rect.y + rect.height > info.height
  )
    throw new RangeError("Window outside page");
  const down = Math.max(
    0,
    Math.ceil(Math.log2(Math.max(rect.width, rect.height) / maxEdge)),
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

// Round outward to include partial pixels at each edge of the mask.
export function pageCrop(
  crop: PageRect,
  thumbnail: { naturalWidth: number; naturalHeight: number },
  info: Pick<ImageInfo, "width" | "height">,
): PageRect {
  const x = Math.floor((crop.x * info.width) / thumbnail.naturalWidth);
  const y = Math.floor((crop.y * info.height) / thumbnail.naturalHeight);
  return {
    x,
    y,
    width:
      Math.ceil(((crop.x + crop.width) * info.width) / thumbnail.naturalWidth) -
      x,
    height:
      Math.ceil(
        ((crop.y + crop.height) * info.height) / thumbnail.naturalHeight,
      ) - y,
  };
}

type Source =
  | { url: string; path: string; page: number }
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
  const { path, page } = source;
  const info = tiled?.info;
  const { x, y, width, height } = tiled?.rect ?? {};
  useEffect(() => {
    const target = canvas.current;
    if (!target) return;
    const controller = new AbortController();
    const { signal } = controller;
    let hasFallback = false;
    const load = async (src: string) => {
      const image = new Image();
      image.src = src;
      await image.decode();
      return image;
    };
    async function paint(target: HTMLCanvasElement) {
      const ctx = target.getContext("2d");
      if (!ctx) return;
      let pyramid = info;
      let rect =
        x !== undefined && y !== undefined && width && height
          ? { x, y, width, height }
          : null;
      if (url) {
        const image = await load(url);
        if (signal.aborted) return;
        const crop = thumbnailContent(image);
        if (!crop) return;
        target.width = crop.width;
        target.height = crop.height;
        ctx.drawImage(image, -crop.x, -crop.y);
        hasFallback = true;
        // A full-size overview already has enough detail for a settled card.
        if (
          Math.max(crop.width, crop.height) >= 512 ||
          (crop.width === image.naturalWidth &&
            crop.height === image.naturalHeight)
        )
          return;
        pyramid = await getImageInfo(path, page, signal);
        if (signal.aborted) return;
        rect = pageCrop(crop, image, pyramid);
        if (rect.width <= crop.width && rect.height <= crop.height) return;
      }
      if (!pyramid || !rect) return;
      const { tile_format: extension } = pyramid;
      const plan = previewTiles(pyramid, rect, url ? 1024 : 512);
      // Keep the overview intact until the whole replacement has decoded.
      const images = await Promise.all(
        plan.tiles.map(async ({ z, x, y, left, top }) => ({
          image: await load(imageTileUrl(path, page, { z, x, y, extension })),
          left,
          top,
        })),
      );
      if (signal.aborted) return;
      target.width = Math.ceil(rect.width / plan.scale);
      target.height = Math.ceil(rect.height / plan.scale);
      for (const { image, left, top } of images) {
        ctx.drawImage(image, left, top);
      }
      if (!url) setPicture(rect);
    }
    void paint(target).catch(() => {
      if (!signal.aborted && !hasFallback) setFailed(true);
    });
    return () => controller.abort();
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
          objectFit: "contain",
          pointerEvents: "none",
        }}
      />
      {picture && children?.(picture)}
    </>
  );
}
