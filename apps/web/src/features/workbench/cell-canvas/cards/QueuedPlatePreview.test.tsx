// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import type { CardPreviewMode } from "../cell-card-geometry";
import type { ArtifactCardSurfaceData } from "../cell-contracts";
import { ArtifactPlatePreview } from "./CellArtifactCard";
import { QueuedPlatePreview } from "./QueuedPlatePreview";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const renderMapFrame = vi.fn<() => Promise<Blob | null>>();
vi.mock("../../artifacts/geo-map/map-snapshot-render", () => ({
  renderMapFrame,
}));

vi.mock("../../artifacts/geo-map-artifact-renderer", () => ({
  GeoMapArtifactRenderer: ({ keepFrameAs }: { keepFrameAs: string }) => (
    <div data-live-map={keepFrameAs} />
  ),
}));

/** Pictures the test settles by hand. */
class TestImage {
  static requested: TestImage[] = [];
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  private url = "";
  get src() {
    return this.url;
  }
  set src(url: string) {
    this.url = url;
    if (url) TestImage.requested.push(this);
  }
}

let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  renderMapFrame.mockReset();
  TestImage.requested = [];
  vi.stubGlobal("Image", TestImage);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const thumbnail = (id: string, edge = 1024) =>
  `/artifacts/${id}/thumbnail?edge=${edge}&page=0`;

async function render(
  id: string,
  props: Partial<React.ComponentProps<typeof QueuedPlatePreview>> = {},
) {
  const surface: ArtifactCardSurfaceData = {
    kind: "artifact",
    previewKind: "image",
    artifactTypeId: "image.raster",
    typeLabel: "Image",
    imageUrl: thumbnail(id),
  };
  await React.act(async () =>
    root.render(
      <QueuedPlatePreview
        cardId="card"
        surface={surface}
        mode="settled"
        inView
        edge={256}
        interactive
        {...props}
      >
        {(drawn) => <i data-drawn={drawn.surface.imageUrl} />}
      </QueuedPlatePreview>,
    ),
  );
}

const requested = () => TestImage.requested.map(({ src }) => src);
const drawn = () =>
  host.querySelector("[data-drawn]")?.getAttribute("data-drawn") ?? null;
const skeleton = () =>
  host
    .querySelector("[data-preview-skeleton]")
    ?.getAttribute("data-preview-skeleton");
const shines = () => host.querySelector("[data-plate-shine]") !== null;
const settle = (event: "onload" | "onerror") =>
  React.act(async () => TestImage.requested.at(-1)![event]!());

describe("QueuedPlatePreview", () => {
  it("shows a skeleton, then the picture at the size the zoom needs", async () => {
    await render("a");
    expect(requested()).toEqual([thumbnail("a", 256)]);
    expect(skeleton()).toBe("loading");
    expect(
      host.querySelector('[data-preview-skeleton-kind="image"]'),
    ).not.toBeNull();
    expect(shines()).toBe(true);
    expect(drawn()).toBeNull();

    await settle("onload");

    expect(skeleton()).toBeUndefined();
    expect(drawn()).toBe(thumbnail("a", 256));
  });

  it("draws a cached picture immediately on remount", async () => {
    await render("cached");
    await settle("onload");
    await React.act(async () => root.render(null));

    await render("cached");

    expect(requested()).toEqual([thumbnail("cached", 256)]);
    expect(drawn()).toBe(thumbnail("cached", 256));
    expect(skeleton()).toBeUndefined();
    expect(shines()).toBe(false);
  });

  it("keeps the old picture under the shine until the new one is there", async () => {
    await render("original");
    await settle("onload");

    await render("b");
    expect(drawn()).toBe(thumbnail("original", 256));
    expect(shines()).toBe(true);

    await settle("onload");
    expect(drawn()).toBe(thumbnail("b", 256));
    expect(shines()).toBe(false);
  });

  it("swaps in a sharper picture on zoom without a loading state", async () => {
    await render("zoom");
    await settle("onload");

    await render("zoom", { edge: 1024 });
    expect(drawn()).toBe(thumbnail("zoom", 256));
    expect(shines()).toBe(false);

    await settle("onload");
    expect(drawn()).toBe(thumbnail("zoom", 1024));
  });

  it("offers a retry once the picture failed twice", async () => {
    await render("retry");
    await settle("onerror");
    expect(requested()).toHaveLength(2);
    await settle("onerror");
    expect(host.textContent).toContain("Preview didn't load.");

    await React.act(async () => host.querySelector("button")!.click());
    await settle("onload");

    expect(drawn()).toBe(thumbnail("retry", 256));
    expect(host.textContent).toBe("");
  });

  it("asks for nothing offscreen and drops the request of a card that leaves", async () => {
    await render("offscreen", { mode: "offscreen", inView: false });
    expect(requested()).toEqual([]);
    expect(skeleton()).toBe("waiting");
    expect(shines()).toBe(false);

    await render("offscreen");
    const [picture] = TestImage.requested;
    await render("offscreen", { mode: "offscreen", inView: false });

    expect(picture?.src).toBe("");
    expect(drawn()).toBeNull();
  });

  it("draws a live card at once, without the queue", async () => {
    await render("live", { mode: "live" });

    expect(drawn()).toBe(thumbnail("live"));
    expect(requested()).toEqual([]);
  });
});

it("clears a failed map to its tile skeleton as soon as the person retries", async () => {
  const retry = Promise.withResolvers<Blob | null>();
  renderMapFrame
    .mockResolvedValueOnce(null)
    .mockResolvedValueOnce(null)
    .mockReturnValue(retry.promise);
  const surface: ArtifactCardSurfaceData = {
    kind: "artifact",
    previewKind: "map",
    workspaceId: "ws",
    artifactTypeId: "gis.vector",
    artifact: {
      artifact_id: "parcels",
      artifact_type: "gis.vector",
      schema_version: 1,
    },
    typeLabel: "Vector layer",
    previewText: "Parcels",
  };

  await React.act(async () =>
    root.render(
      <ArtifactPlatePreview
        card={{
          id: "map",
          kind: "artifact",
          title: "Parcels",
          subtitle: "Vector layer",
          col: 0,
          row: 0,
          widthCells: 10,
          heightCells: 8,
          ports: [],
        }}
        surface={surface}
        selected={false}
        previewMode="settled"
      />,
    ),
  );

  expect(host.querySelector("[data-preview-failure]")).not.toBeNull();
  expect(host.querySelector("svg")).toBeNull();
  expect(host.textContent).not.toContain("Parcels");

  await React.act(async () => host.querySelector("button")!.click());

  expect(host.querySelector("[data-preview-failure]")).toBeNull();
  expect(
    host.querySelector('[data-preview-skeleton-kind="map"]'),
  ).not.toBeNull();
  expect(skeleton()).toBe("loading");

  await React.act(async () => retry.resolve(null));
});

describe("GeoJSON file cards", () => {
  const toggle = () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Pan and zoom"]');
  const plate = () => host.querySelector('[data-artifact-preview="text"]')!;

  async function renderFile(id: string, mode: CardPreviewMode) {
    await React.act(async () =>
      root.render(
        <ArtifactPlatePreview
          card={{
            id: "card",
            kind: "artifact",
            title: "Parcels",
            subtitle: "GeoJSON",
            col: 0,
            row: 0,
            widthCells: 10,
            heightCells: 8,
            ports: [],
          }}
          surface={{
            kind: "artifact",
            previewKind: "text",
            workspaceId: "ws",
            artifactTypeId: "file.geojson",
            artifact: {
              artifact_id: id,
              artifact_type: "file.geojson",
              schema_version: 1,
            },
            typeLabel: "GeoJSON",
          }}
          selected={mode === "selected"}
          previewMode={mode}
          inView={mode !== "offscreen"}
        />,
      ),
    );
  }

  it("requests neither a frame nor the file offscreen", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);

    await renderFile("offscreen-file", "offscreen");

    expect(renderMapFrame).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
    expect(skeleton()).toBe("waiting");
  });

  it("uses the settled frame until activated, then restores it on deactivation", async () => {
    const frame = Promise.withResolvers<Blob | null>();
    renderMapFrame.mockReturnValue(frame.promise);
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL() {
          return "blob:parcels";
        }
      },
    );

    await renderFile("valid-file", "settled");

    expect(
      host.querySelector('[data-preview-skeleton-kind="map"]'),
    ).not.toBeNull();
    expect(plate().classList.contains("map")).toBe(true);
    expect(toggle()).toBeNull();

    await React.act(async () => frame.resolve(new Blob(["frame"])));
    await renderFile("valid-file", "selected");

    expect(host.querySelector("[data-map-frame]")?.getAttribute("src")).toBe(
      "blob:parcels",
    );
    expect(host.querySelector("[data-cell-interactive-viewport]")).toBeNull();
    expect(fetch).not.toHaveBeenCalled();

    await React.act(async () => toggle()!.click());

    expect(
      host.querySelector(
        '[data-cell-interactive-viewport] [data-live-map="valid-file"]',
      ),
    ).not.toBeNull();

    await React.act(async () => toggle()!.click());

    expect(host.querySelector("[data-cell-interactive-viewport]")).toBeNull();
    expect(host.querySelector("[data-map-frame]")).not.toBeNull();
    expect(renderMapFrame).toHaveBeenCalledTimes(1);
  });

  it.each([400, 413])(
    "shows the file text and removes map controls after HTTP %i",
    async (status) => {
      const frame = Promise.withResolvers<Blob | null>();
      renderMapFrame.mockReturnValue(frame.promise);
      const fetch = vi.fn(
        async () => new Response('{"name":"unmapped parcels"}'),
      );
      vi.stubGlobal("fetch", fetch);
      await renderFile(`rejected-${status}`, "selected");
      expect(fetch).not.toHaveBeenCalled();

      await React.act(async () => toggle()!.click());
      await React.act(async () =>
        frame.reject(new ApiError(status, "Cannot render")),
      );

      expect(host.textContent).toContain("unmapped parcels");
      expect(host.querySelector("[data-preview-failure]")).toBeNull();
      expect(host.querySelector("[data-cell-interactive-viewport]")).toBeNull();
      expect(plate().classList.contains("map")).toBe(false);
      expect(toggle()).toBeNull();
      expect(renderMapFrame).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ["HTTP 503", "unavailable", new ApiError(503, "Unavailable")],
    ["a network error", "offline", new TypeError("Failed to fetch")],
  ])(
    "keeps the map plate with a working retry after %s",
    async (_, id, error) => {
      renderMapFrame.mockRejectedValue(error);
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      vi.stubGlobal(
        "URL",
        class extends URL {
          static override createObjectURL() {
            return "blob:retried";
          }
        },
      );

      await renderFile(id, "settled");

      expect(host.querySelector("[data-preview-failure]")).not.toBeNull();
      expect(plate().classList.contains("map")).toBe(true);
      expect(fetch).not.toHaveBeenCalled();

      renderMapFrame.mockResolvedValue(new Blob(["frame"]));
      await React.act(async () => host.querySelector("button")!.click());

      expect(host.querySelector("[data-preview-failure]")).toBeNull();
      expect(host.querySelector("[data-map-frame]")?.getAttribute("src")).toBe(
        "blob:retried",
      );
    },
  );
});
