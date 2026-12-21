// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import {
  createPreviewHolder,
  holdPreview,
} from "../../artifacts/preview-queue/preview-queue-store";
import { CanvasPreviewProgress } from "./CanvasPreviewProgress";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let host: HTMLDivElement;
let root: Root;
let releases: (() => void)[];

beforeEach(async () => {
  vi.useFakeTimers();
  releases = [];
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  await React.act(async () =>
    root.render(<CanvasPreviewProgress compact={false} raised={false} />),
  );
});

afterEach(async () => {
  await React.act(async () => {
    for (const release of releases) release();
    root.unmount();
  });
  host.remove();
  vi.useRealTimers();
});

async function hold(key: string) {
  const load = Promise.withResolvers<void>();
  const run = vi.fn(() => load.promise);
  await React.act(async () => {
    releases.push(
      holdPreview(createPreviewHolder(), {
        key,
        lane: "light",
        ready: false,
        priority: "view",
        countedCardId: key,
        run,
      }),
    );
  });
  return { ...load, run };
}

const advance = (ms: number) =>
  React.act(async () => vi.advanceTimersByTimeAsync(ms));
const bar = () => host.querySelector('[role="progressbar"]');
const status = () => host.querySelector('[role="status"]')?.textContent;

describe("CanvasPreviewProgress", () => {
  it("counts the loaded previews and announces only the start and the end", async () => {
    const first = await hold("a");
    const second = await hold("b");
    await advance(400);
    expect(bar()?.textContent).toBe("Previews 0 of 2");
    expect(status()).toBe("Loading previews");

    await React.act(async () => first.resolve());
    expect(bar()?.getAttribute("aria-valuenow")).toBe("1");
    expect(status()).toBe("Loading previews");

    await React.act(async () => second.resolve());
    await advance(900);
    expect(bar()).toBeNull();
    expect(status()).toBe("Previews loaded");
  });

  it("stays hidden for a load that ends at once", async () => {
    const load = await hold("a");
    await advance(200);
    await React.act(async () => load.resolve());

    await advance(2000);

    expect(bar()).toBeNull();
    expect(status()).toBe("");
  });

  it("says how many failed and loads them again", async () => {
    const load = await hold("a");
    await React.act(async () => load.reject(new ApiError(404, "gone")));
    expect(status()).toBe("1 preview didn't load");

    await React.act(async () => host.querySelector("button")!.click());

    expect(load.run).toHaveBeenCalledTimes(2);
  });
});
