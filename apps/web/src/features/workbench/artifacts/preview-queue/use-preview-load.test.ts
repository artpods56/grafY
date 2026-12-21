// @vitest-environment jsdom
import { expect, it, vi } from "vitest";

import { renderHook } from "../../test/renderHook";
import { usePreviewLoad, usePreviewProgress } from "./use-preview-load";

it("publishes an out-of-band cache hit and cancels the redundant load", async () => {
  const run = vi.fn(
    (signal: AbortSignal) =>
      new Promise<void>((_, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      }),
  );
  const { result, rerender } = await renderHook(
    ({ ready }: { ready: boolean }) => ({
      phase: usePreviewLoad({
        key: "scan",
        lane: "light",
        countedCardId: "card",
        priority: "view",
        ready,
        run,
      }),
      progress: usePreviewProgress(),
    }),
    { ready: false },
  );
  expect(result.current.phase).toBe("loading");
  expect(result.current.progress.settled).toBe(0);

  await rerender({ ready: true });

  expect(run.mock.calls[0]?.[0].aborted).toBe(true);
  expect(result.current.phase).toBe("ready");
  expect(result.current.progress).toEqual({ total: 1, settled: 1, failed: 0 });
});
