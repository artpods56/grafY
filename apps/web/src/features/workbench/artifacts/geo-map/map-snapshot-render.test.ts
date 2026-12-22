// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

import { getArtifactGeoRender } from "@/lib/api/renders";
import { renderMapFrame } from "./map-snapshot-render";

const { remove, once, toBlob } = vi.hoisted(() => ({
  remove: vi.fn(),
  once: vi.fn<(event: string, handler: () => void) => void>(),
  toBlob: vi.fn(),
}));

vi.mock("maplibre-gl", () => ({
  default: {
    Map: class {
      once = once;
      getCanvas() {
        return { toBlob };
      }
      remove = remove;
    },
  },
}));
vi.mock("@/lib/api/renders", () => ({
  getArtifactGeoRender: vi.fn(async () => ({ layers: [] })),
}));
vi.mock("./layer-overrides", () => ({ applyLayerOverrides: vi.fn() }));
vi.mock("./map-style", () => ({
  createGeoMapStyle: () => ({}),
  normalizedMapBounds: () => null,
}));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

const request = {
  workspaceId: "ws",
  artifactId: "map",
  width: 300,
  height: 200,
  fresh: false,
};

it("cancels the hidden map while waiting for tiles and clears its timeout", async () => {
  vi.useFakeTimers();
  const controller = new AbortController();
  const waiting = Promise.withResolvers<void>();
  once.mockImplementationOnce(() => waiting.resolve());
  const frame = renderMapFrame(request, controller.signal);
  await waiting.promise;
  expect(getArtifactGeoRender).toHaveBeenCalledWith(
    "ws",
    "map",
    controller.signal,
  );
  expect(document.querySelector('[aria-hidden="true"]')).not.toBeNull();

  controller.abort();
  const result = await frame;

  expect(result).toBeNull();
  expect(remove).toHaveBeenCalledOnce();
  expect(document.querySelector('[aria-hidden="true"]')).toBeNull();
  expect(vi.getTimerCount()).toBe(0);
});

it("releases the hidden map without waiting for a cancelled PNG encoding", async () => {
  const controller = new AbortController();
  const encoding = Promise.withResolvers<void>();
  once.mockImplementation((_, handler) => handler());
  toBlob.mockImplementationOnce(() => encoding.resolve());
  const frame = renderMapFrame(request, controller.signal);
  await encoding.promise;

  controller.abort();
  const result = await frame;

  expect(result).toBeNull();
  expect(remove).toHaveBeenCalledOnce();
  expect(document.querySelector('[aria-hidden="true"]')).toBeNull();
});
