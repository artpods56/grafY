// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MapFrameRequest } from "./map-snapshot-queue-reducer";

const renderMapFrame =
  vi.fn<
    (request: MapFrameRequest, signal: AbortSignal) => Promise<Blob | null>
  >();
vi.mock("./map-snapshot-render", () => ({ renderMapFrame }));

let store: typeof import("./map-snapshot-store");
let hooks: typeof import("./use-map-frame");
let root: Root;
let host: HTMLDivElement;
let urls: number;

beforeEach(async () => {
  // The store lives for the page: a fresh module per test.
  vi.resetModules();
  store = await import("./map-snapshot-store");
  hooks = await import("./use-map-frame");
  renderMapFrame.mockReset();
  urls = 0;
  URL.createObjectURL = vi.fn(() => `blob:frame-${++urls}`);
  URL.revokeObjectURL = vi.fn();
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  React.act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

function Card({ id, asking = true }: { id: string; asking?: boolean }) {
  const frame = hooks.useMapFrame(id);
  hooks.useMapFrameRequest(
    asking && frame === undefined
      ? {
          artifactId: id,
          workspaceId: "ws",
          width: 392,
          height: 276,
          fresh: false,
        }
      : null,
  );
  return <span data-card={id} data-frame={String(frame)} />;
}

function frameOf(id: string) {
  return host.querySelector(`[data-card="${id}"]`)?.getAttribute("data-frame");
}

function deferred() {
  let resolve!: (blob: Blob | null) => void;
  const promise = new Promise<Blob | null>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function canvasWith(blob: Blob | null) {
  const canvas = document.createElement("canvas");
  canvas.toBlob = (callback) => callback(blob);
  return canvas;
}

describe("map snapshot store", () => {
  it("draws the frames settled cards ask for one at a time", async () => {
    const first = deferred();
    const second = deferred();
    renderMapFrame
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);

    await React.act(async () => {
      root.render(
        <>
          <Card id="a" />
          <Card id="b" />
        </>,
      );
    });
    expect(renderMapFrame).toHaveBeenCalledTimes(1);
    expect(renderMapFrame.mock.calls[0]?.[0].artifactId).toBe("a");
    expect(frameOf("a")).toBe("undefined");

    await React.act(async () => first.resolve(new Blob(["a"])));
    expect(frameOf("a")).toBe("blob:frame-1");
    expect(renderMapFrame).toHaveBeenCalledTimes(2);

    await React.act(async () => second.resolve(new Blob(["b"])));
    expect(frameOf("b")).toBe("blob:frame-2");
  });

  it("aborts a withdrawn frame and discards a late result without poisoning the cache", async () => {
    const hidden = deferred();
    renderMapFrame
      .mockReturnValueOnce(hidden.promise)
      .mockResolvedValueOnce(new Blob(["b"]));
    await React.act(async () => root.render(<Card id="a" />));
    const signal = renderMapFrame.mock.calls[0]![1];

    await React.act(async () => root.render(<Card id="b" />));
    expect(signal.aborted).toBe(true);

    await React.act(async () => hidden.resolve(new Blob(["late"])));

    expect(store.readMapFrame("a")).toBeUndefined();
    expect(frameOf("b")).toBe("blob:frame-1");
  });

  it("releases a stalled map so the next map draws before the retry", async () => {
    vi.useFakeTimers();
    renderMapFrame
      .mockImplementationOnce(
        (_, signal) =>
          new Promise((resolve) => {
            signal.addEventListener("abort", () => resolve(null), {
              once: true,
            });
          }),
      )
      .mockResolvedValue(new Blob(["frame"]));
    await React.act(async () =>
      root.render(
        <>
          <Card id="a" />
          <Card id="b" />
        </>,
      ),
    );

    await React.act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });

    expect(
      renderMapFrame.mock.calls.map(([request]) => request.artifactId),
    ).toEqual(["a", "b", "a"]);
    expect(frameOf("a")).toBe("blob:frame-2");
    expect(frameOf("b")).toBe("blob:frame-1");
  });

  it("clears failure immediately when a retry waits for camera rest", async () => {
    vi.useFakeTimers();
    renderMapFrame
      .mockResolvedValueOnce(null)
      .mockResolvedValue(new Blob(["retry"]));
    await React.act(async () => root.render(<Card id="a" />));
    expect(frameOf("a")).toBe("null");
    store.noteCanvasCameraMotion();

    await React.act(async () => hooks.retryMapFrame("a"));

    expect(frameOf("a")).toBe("undefined");
    expect(renderMapFrame).toHaveBeenCalledTimes(1);

    await React.act(async () => {
      vi.advanceTimersByTime(250);
    });
    expect(frameOf("a")).toBe("blob:frame-1");
  });

  it("starts no frame until the canvas camera has rested", async () => {
    vi.useFakeTimers();
    renderMapFrame.mockResolvedValue(new Blob(["a"]));
    store.noteCanvasCameraMotion();

    await React.act(async () => root.render(<Card id="a" />));
    expect(renderMapFrame).not.toHaveBeenCalled();

    await React.act(async () => {
      vi.advanceTimersByTime(200);
      store.noteCanvasCameraMotion();
      vi.advanceTimersByTime(200);
    });
    expect(renderMapFrame).not.toHaveBeenCalled();

    await React.act(async () => {
      vi.advanceTimersByTime(60);
    });
    expect(renderMapFrame).toHaveBeenCalledTimes(1);
  });

  it("shows a live map's last frame and draws nothing over it", async () => {
    store.keepLiveMapFrame("a", canvasWith(new Blob(["live"])));

    await React.act(async () => root.render(<Card id="a" />));

    expect(frameOf("a")).toBe("blob:frame-1");
    expect(renderMapFrame).not.toHaveBeenCalled();
  });

  it("keeps the live frame when a hidden-map frame for it lands later", async () => {
    const hidden = deferred();
    renderMapFrame.mockReturnValueOnce(hidden.promise);
    await React.act(async () => root.render(<Card id="a" />));

    store.keepLiveMapFrame("a", canvasWith(new Blob(["live"])));
    await React.act(async () => hidden.resolve(new Blob(["hidden"])));

    expect(frameOf("a")).toBe("blob:frame-1");
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it("says when a map could not be drawn, and does not try again", async () => {
    renderMapFrame.mockResolvedValue(null);

    await React.act(async () => root.render(<Card id="a" />));
    expect(frameOf("a")).toBe("null");

    await React.act(async () => root.render(<Card id="a" key="again" />));
    expect(renderMapFrame).toHaveBeenCalledTimes(1);
  });

  it("revokes the oldest frames no card shows once the cache is full", async () => {
    await React.act(async () =>
      root.render(<Card id="map-0" asking={false} />),
    );
    React.act(() => {
      for (let index = 0; index <= 65; index += 1) {
        store.keepLiveMapFrame(
          `map-${index}`,
          canvasWith(new Blob([`${index}`])),
        );
      }
    });

    // map-0 is on a card, so map-1 and map-2 go first.
    expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
    expect(URL.revokeObjectURL).toHaveBeenNthCalledWith(1, "blob:frame-2");
    expect(URL.revokeObjectURL).toHaveBeenNthCalledWith(2, "blob:frame-3");
    expect(frameOf("map-0")).toBe("blob:frame-1");
  });
});
