import { afterEach, expect, it, vi } from "vitest";

import { isPictureCached, loadPicture } from "./load-picture";

afterEach(() => vi.unstubAllGlobals());

it("remembers only the last 512 successful URLs and detaches completed loads", async () => {
  vi.stubGlobal(
    "Image",
    class {
      onload?: () => void;
      set src(url: string) {
        if (url) this.onload?.();
      }
    },
  );
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, "removeEventListener");

  for (let i = 0; i <= 512; i++)
    await loadPicture("image-" + i, controller.signal);

  expect(remove).toHaveBeenCalledTimes(513);
  expect(isPictureCached("image-0")).toBe(false);
  expect(isPictureCached("image-1")).toBe(true);
  expect(isPictureCached("image-512")).toBe(true);
});

it("does not remember an image cancelled during decoding", async () => {
  const decoded = Promise.withResolvers<void>();
  vi.stubGlobal(
    "Image",
    class {
      onload?: () => void;
      set src(url: string) {
        if (url) this.onload?.();
      }
      decode() {
        return decoded.promise;
      }
    },
  );
  const controller = new AbortController();
  const loading = loadPicture("cancelled", controller.signal);

  controller.abort();
  decoded.resolve();

  await expect(loading).rejects.toMatchObject({ name: "AbortError" });
  expect(isPictureCached("cancelled")).toBe(false);
});

it("detaches a failed picture without remembering it", async () => {
  vi.stubGlobal(
    "Image",
    class {
      onerror?: () => void;
      set src(url: string) {
        if (url) this.onerror?.();
      }
    },
  );
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, "removeEventListener");

  const loading = loadPicture("broken", controller.signal);

  await expect(loading).rejects.toThrow("could not load");
  expect(remove).toHaveBeenCalledOnce();
  expect(isPictureCached("broken")).toBe(false);
});
