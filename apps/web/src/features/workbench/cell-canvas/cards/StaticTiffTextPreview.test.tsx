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

// jsdom never loads a picture: here every one is decoded at once.
vi.mock(
  "../../artifacts/preview-queue/load-picture",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("../../artifacts/preview-queue/load-picture")
    >()),
    loadPicture: vi.fn(async (url: string) => {
      if (url.includes("broken"))
        throw new Error("The picture could not load.");
      return new Image();
    }),
  }),
);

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
  it("keeps the file descriptor out of the plate while the overlay locates the scan", async () => {
    const result = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => result.promise);
    const surface = surfaceOf({ url: CONTENT_URL, recognized: true });

    await render(surface, "settled", new Map());

    const plate = container.querySelector(
      '[data-artifact-preview="tiff-text"]',
    );
    expect(
      plate?.querySelector('[data-preview-skeleton-kind="image"]'),
    ).not.toBeNull();
    expect(plate?.textContent).not.toContain("recognized.json");

    await React.act(async () => result.resolve(Response.json(PAYLOAD)));

    expect(plate?.querySelector("[data-preview-skeleton]")).toBeNull();
    expect(plate?.querySelector("img")?.src).toContain("/artifacts/scan-1/");
  });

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

  it.each(["scan-1", "raster-2"])(
    "never draws the old outlines over the new raster when the detector switches to %s on the same TIFF",
    async (artifactId) => {
      const cache: Cache = new Map();
      const raster = {
        artifact_id: "raster-1",
        artifact_type: "image.virtual_raster",
        schema_version: 1,
      };
      vi.stubGlobal(
        "fetch",
        vi.fn(async () => Response.json({ ...PAYLOAD, raster })),
      );
      const surface = (id: string) =>
        surfaceOf({
          url: CONTENT_URL,
          recognized: false,
          linkedWindow: {
            artifactId: id,
            selection: { window: PAYLOAD.window, onChange: vi.fn() },
          },
        });
      await render(surface("raster-1"), "settled", cache);
      await vi.waitFor(() =>
        expect(container.querySelector("canvas")).not.toBeNull(),
      );

      await render(surface(artifactId), "settled", cache);
      await flush();

      expect(container.querySelector("canvas")).toBeNull();
      expect(container.querySelector("img")?.getAttribute("src")).toContain(
        "/artifacts/" + artifactId + "/source/region",
      );
    },
  );

  it("keeps the old picture whole under the shine while a replacement result is pending", async () => {
    const cache = new Map();
    const linkedWindow = {
      artifactId: "scan-1",
      selection: { window: PAYLOAD.window, onChange: vi.fn() },
    };
    await render(
      surfaceOf({ url: CONTENT_URL, recognized: true, linkedWindow }),
      "settled",
      cache,
    );
    await vi.waitFor(() =>
      expect(container.querySelector("canvas")).not.toBeNull(),
    );
    const next = Promise.withResolvers<Response>();
    vi.stubGlobal("fetch", () => next.promise);

    await render(
      surfaceOf({ url: "/new-result", recognized: true, linkedWindow }),
      "settled",
      cache,
    );

    expect(container.querySelector("canvas")).not.toBeNull();
    expect(container.querySelector("img")?.getAttribute("src")).toContain(
      "/artifacts/scan-1/",
    );
    expect(container.querySelector("[data-plate-shine]")).not.toBeNull();

    await React.act(async () => next.resolve(Response.json(PAYLOAD)));
    await flush();

    expect(container.querySelector("canvas")).not.toBeNull();
    expect(container.querySelector("[data-plate-shine]")).toBeNull();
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

describe("standalone virtual raster cards", () => {
  const artifact = {
    artifact_id: "filtered",
    artifact_type: "image.virtual_raster",
    schema_version: 1,
  };
  const source = {
    artifact_id: "original",
    artifact_type: "file.tiff",
    schema_version: 1,
  };
  const features = {
    artifact_id: "outline",
    artifact_type: "geo.feature_collection",
    schema_version: 1,
  };
  const surface: ArtifactCardSurfaceData = {
    kind: "artifact",
    previewKind: "tiff",
    artifactTypeId: artifact.artifact_type,
    typeLabel: "Virtual raster",
    workspaceId: "ws",
    artifact,
    imageUrl: "/thumbnail",
  };
  const descriptor = artifactInlineContentUrl("ws", artifact.artifact_id);
  const info = {
    width: 800,
    height: 600,
    page_count: 3,
    tile_size: 256,
    min_level: 8,
    max_level: 10,
    tile_format: "png",
  };
  function mockRaster(read: () => Response) {
    const fetch = vi.fn(async (url: string) =>
      url === descriptor ? read() : Response.json(info),
    );
    vi.stubGlobal("fetch", fetch);
    return fetch;
  }
  async function details() {
    await React.act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Layer details"]')!
        .click(),
    );
    return document.querySelector('[role="dialog"]')!;
  }

  it("shares the descriptor between the static badge and live viewer and isolates the controls from canvas keys", async () => {
    const fetch = mockRaster(() =>
      Response.json({
        source,
        steps: [{ transform_id: "image.unsharp_mask" }],
      }),
    );
    const cache = new Map();
    await render(surface, "settled", cache);
    await render(surface, "selected", cache);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(
      container.querySelector("[data-cell-interactive-viewport]"),
    ).toBeNull();

    await React.act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Pan and zoom"]')!
        .click(),
    );

    expect(fetch.mock.calls.filter(([url]) => url === descriptor)).toHaveLength(
      1,
    );
    expect(
      container.querySelector("[data-cell-interactive-viewport]"),
    ).not.toBeNull();
    const keyDown = vi.fn();
    document.body.addEventListener("keydown", keyDown);
    for (const label of ["Layer details", "Zoom in", "Next page"]) {
      const control = container.querySelector('[aria-label="' + label + '"]')!;
      for (const key of ["Delete", "Backspace", "F", "Escape"])
        control.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
    }
    document.body.removeEventListener("keydown", keyDown);
    expect(keyDown).not.toHaveBeenCalled();

    const popup = await details();

    expect(popup.textContent).toContain("Unsharp mask");
    expect(popup.textContent).toContain("Zoom in to see fine filters");
    expect(popup.textContent).toContain("Preview only");
  });

  it.each([{ masks: [] }, { masks: [{ features, page: 1 }] }])(
    "explains an unchanged page and masks elsewhere (%j)",
    async ({ masks }) => {
      mockRaster(() => Response.json({ source, steps: [], masks }));
      await render(surface, "live", new Map());

      const popup = await details();

      expect(container.querySelector('[aria-label="Scan source"]')).toBeNull();
      expect(popup.textContent).toContain("No changes on this page");
      if (masks.length)
        expect(popup.textContent).toContain("Other pages with masks · 2");
    },
  );

  it("shows a comparison after paging to a mask", async () => {
    mockRaster(() => Response.json({ source, masks: [{ features, page: 1 }] }));
    await render(surface, "live", new Map());
    expect(container.querySelector('[aria-label="Scan source"]')).toBeNull();

    await React.act(async () =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Next page"]')!
        .click(),
    );

    expect(
      container.querySelector('[role="radio"][aria-checked="true"]')
        ?.textContent,
    ).toBe("Layers");
  });

  it("opens a windowless raster with layer controls after retrying its descriptor", async () => {
    const read = vi
      .fn(() =>
        Response.json({ source, steps: [{ transform_id: "image.grayscale" }] }),
      )
      .mockReturnValueOnce(new Response(null, { status: 503 }));
    mockRaster(read);
    await render(surface, "live", new Map());

    expect(container.querySelector("[data-tiff-viewport]")).toBeNull();
    expect(container.querySelector("img")?.src).toContain("/thumbnail");
    const status = container.querySelector('[role="status"]');
    expect(status?.textContent).toContain("Layer details unavailable");

    await React.act(async () => status!.querySelector("button")!.click());

    expect(read).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-tiff-viewport]")).not.toBeNull();
    expect(
      container.querySelector('[aria-label="Scan source"]'),
    ).not.toBeNull();
  });
});
