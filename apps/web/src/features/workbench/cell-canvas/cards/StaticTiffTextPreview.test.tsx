// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig, type Cache } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { artifactInlineContentUrl } from "@/lib/api/artifacts";

import type { CardPreviewMode } from "../cell-card-geometry";
import type { ArtifactCardSurfaceData } from "../cell-contracts";
import type { CellCardModel } from "../cell-model";
import { CellArtifactCard } from "./CellArtifactCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const CARD: CellCardModel = {
  id: "recognized",
  kind: "artifact",
  title: "Recognized text",
  subtitle: "Recognized TIFF text",
  col: 0,
  row: 0,
  widthCells: 10,
  heightCells: 8,
  ports: [],
};

const CONTENT_URL = artifactInlineContentUrl("ws", "recognized-1");
const INPUT_URL = artifactInlineContentUrl("ws", "detected-1");

const BOX = [
  [1210, 810],
  [1260, 810],
  [1260, 840],
  [1210, 840],
];

const PAYLOAD = {
  source: { artifact_id: "scan-1" },
  window: { page: 0, col: 1200, row: 800, width: 780, height: 682 },
  regions: [
    { polygon: BOX, reading: { text: "Mahilow" } },
    { polygon: BOX, reading: { text: "Orsha" } },
  ],
};

function surfaceOf(
  tiffText: NonNullable<ArtifactCardSurfaceData["tiffText"]>,
): ArtifactCardSurfaceData {
  return {
    kind: "artifact",
    previewKind: "tiff-text",
    artifactTypeId: "ocr.tiff_recognized_text",
    typeLabel: "Recognized TIFF text",
    filename: "recognized.json",
    workspaceId: "ws",
    tiffText,
  };
}

let container: HTMLDivElement;
let root: Root;
let contentReads: string[];
let ctx: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  contentReads = [];
  vi.stubGlobal("fetch", async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url === CONTENT_URL || url === INPUT_URL) {
      contentReads.push(url);
      return Response.json(PAYLOAD);
    }
    return new Response(null, { status: 404 });
  });
  ctx = {
    resetTransform: vi.fn(),
    clearRect: vi.fn(),
    setTransform: vi.fn(),
    fill: vi.fn(),
    stroke: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    ctx as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal(
    "Path2D",
    class {
      moveTo() {}
      lineTo() {}
      closePath() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(
  surface: ArtifactCardSurfaceData,
  previewMode: CardPreviewMode,
  cache: Cache,
) {
  await React.act(async () => {
    root.render(
      <SWRConfig value={{ provider: () => cache, dedupingInterval: 0 }}>
        <CellArtifactCard
          card={CARD}
          surface={surface}
          selected={previewMode === "live" || previewMode === "selected"}
          dragging={false}
          connectedPortIds={new Set()}
          previewMode={previewMode}
        />
      </SWRConfig>,
    );
  });
}

async function flush() {
  await React.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("a settled recognized-text card", () => {
  it("keeps a selected scan draggable until activated and resets on deselection", async () => {
    const cache: Cache = new Map();
    const surface = surfaceOf({ url: CONTENT_URL, recognized: true });
    const toggle = () =>
      container.querySelector<HTMLButtonElement>(
        'button[aria-label="Pan and zoom"]',
      );
    const viewport = () =>
      container.querySelector("[data-cell-interactive-viewport]");
    await render(surface, "selected", cache);
    await flush();
    expect(viewport()).toBeNull();
    expect(toggle()?.getAttribute("aria-pressed")).toBe("false");
    await React.act(async () => toggle()?.click());
    expect(viewport()).not.toBeNull();
    await React.act(async () => toggle()?.click());
    expect(viewport()).toBeNull();
    await React.act(async () => toggle()?.click());
    await render(surface, "settled", cache);
    expect(toggle()).toBeNull();
    await render(surface, "selected", cache);
    expect(viewport()).toBeNull();
  });

  it("reads nothing offscreen, once on screen, and nothing more going live", async () => {
    const cache: Cache = new Map();
    const surface = surfaceOf({ url: CONTENT_URL, recognized: true });

    await render(surface, "offscreen", cache);
    await flush();
    expect(contentReads).toEqual([]);

    await render(surface, "settled", cache);
    await vi.waitFor(() =>
      expect(
        container.querySelector(
          'canvas[aria-label="2 recognized text regions"]',
        ),
      ).not.toBeNull(),
    );
    expect(contentReads).toEqual([CONTENT_URL]);
    // The crop of the detection window, at the route's sharpest edge.
    expect(container.querySelector("img")?.getAttribute("src")).toContain(
      "/artifacts/scan-1/source/region?x=1200&y=800&width=780&height=682&page=0&max_edge=1024",
    );

    // The live viewer reads the same key: no second request for the result.
    await render(surface, "live", cache);
    await flush();
    expect(container.querySelector("[data-tiff-viewport]")).not.toBeNull();
    expect(contentReads).toEqual([CONTENT_URL]);

    // Back offscreen it keeps its picture and reads nothing new.
    await render(surface, "offscreen", cache);
    await flush();
    expect(container.querySelector("img")).not.toBeNull();
    expect(contentReads).toEqual([CONTENT_URL]);
  });

  it("draws its outlines at the display's pixel density", async () => {
    vi.stubGlobal("devicePixelRatio", 2);
    vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(390);
    vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(341);
    await render(
      surfaceOf({ url: CONTENT_URL, recognized: true }),
      "settled",
      new Map(),
    );
    await vi.waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const canvas = container.querySelector("canvas");
    // A 390×341 plate showing the 780×682 crop at half its pixels.
    expect(canvas?.width).toBe(780);
    expect(canvas?.height).toBe(682);
    expect(ctx.setTransform).toHaveBeenCalledWith(1, 0, 0, 1, -1200, -800);
    expect(ctx.stroke).toHaveBeenCalled();
  });

  it("shows its producer's input regions, and holds the picture while it works", async () => {
    const cache: Cache = new Map();
    await render(
      surfaceOf({
        url: null,
        recognized: true,
        inputRegionsUrl: INPUT_URL,
        producerState: "working",
      }),
      "settled",
      cache,
    );
    await vi.waitFor(() =>
      expect(
        container.querySelector('canvas[aria-label="2 detected text regions"]'),
      ).not.toBeNull(),
    );
    expect(contentReads).toEqual([INPUT_URL]);
    expect(container.querySelector("[data-plate-shine]")).not.toBeNull();
  });

  it("reads nothing for a card that mounts offscreen and has nothing cached", async () => {
    await render(
      surfaceOf({ url: CONTENT_URL, recognized: true }),
      "offscreen",
      new Map(),
    );
    await flush();
    expect(contentReads).toEqual([]);
    expect(container.querySelector("img")).toBeNull();
  });

  it("says the last run failed instead of waiting, when live", async () => {
    await render(
      surfaceOf({ url: null, recognized: true, producerState: "failed" }),
      "live",
      new Map(),
    );
    expect(container.textContent).toContain("The last run failed");
    expect(container.textContent).not.toContain("Waiting");
    expect(container.querySelector("[data-plate-shine]")).toBeNull();
  });
});
