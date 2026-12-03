// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";
import { pdfPath } from "@/lib/api/pdf";
import {
  pdfFailureMessage,
  usePdfPageInfos,
  type PdfPageInfoState,
} from "./use-pdf-page-infos";

const request = vi.fn();
const notifyUnauthorized = vi.fn();
vi.mock("@/lib/api/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/client")>()),
  request: (...args: unknown[]) => request(...args),
  notifyUnauthorized: () => notifyUnauthorized(),
}));

const mountedRoots: Array<{ root: Root; host: HTMLElement }> = [];

function mountHarness(initialProps: {
  workspaceId: string | null;
  artifactIds: readonly string[];
}) {
  (
    globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  let latest: {
    pageInfos: ReadonlyMap<string, PdfPageInfoState>;
    retry: (artifactId: string) => void;
  } = { pageInfos: new Map(), retry: () => {} };

  function Harness({
    workspaceId,
    artifactIds,
  }: {
    workspaceId: string | null;
    artifactIds: readonly string[];
  }) {
    latest = usePdfPageInfos(workspaceId, artifactIds);
    return null;
  }

  const rerender = (props: {
    workspaceId: string | null;
    artifactIds: readonly string[];
  }) => {
    act(() => {
      root.render(<Harness {...props} />);
    });
  };

  rerender(initialProps);
  mountedRoots.push({ root, host });
  return {
    get current() {
      return latest;
    },
    rerender,
  };
}

async function flush() {
  await act(async () => {});
}

afterEach(() => {
  while (mountedRoots.length > 0) {
    const entry = mountedRoots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.host.remove();
  }
  request.mockReset();
  notifyUnauthorized.mockReset();
});

describe("usePdfPageInfos", () => {
  it("fetches page counts once and caches them across rerenders", async () => {
    request.mockResolvedValue({ page_count: 5 });
    const harness = mountHarness({
      workspaceId: "ws-1",
      artifactIds: ["pdf-1"],
    });
    await flush();

    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(
      "GET",
      `${pdfPath("ws-1", "pdf-1")}/info`,
      { signal: expect.anything() },
    );
    expect(harness.current.pageInfos.get("pdf-1")).toEqual({
      status: "ready",
      pageCount: 5,
    });

    harness.rerender({ workspaceId: "ws-1", artifactIds: ["pdf-1"] });
    await flush();
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("records readable errors and retries on demand", async () => {
    request
      .mockRejectedValueOnce(new ApiError(422, "unreadable"))
      .mockResolvedValueOnce({ page_count: 3 });

    const harness = mountHarness({
      workspaceId: "ws-1",
      artifactIds: ["pdf-1"],
    });
    await flush();

    expect(harness.current.pageInfos.get("pdf-1")).toEqual({
      status: "error",
      message: pdfFailureMessage(422),
    });

    act(() => {
      harness.current.retry("pdf-1");
    });
    await flush();

    expect(request).toHaveBeenCalledTimes(2);
    expect(harness.current.pageInfos.get("pdf-1")).toEqual({
      status: "ready",
      pageCount: 3,
    });
  });

  it("notifies unauthorized on 401 failures", async () => {
    request.mockRejectedValueOnce(new ApiError(401, "unauthorized"));
    const harness = mountHarness({
      workspaceId: "ws-1",
      artifactIds: ["pdf-1"],
    });
    await flush();

    expect(notifyUnauthorized).toHaveBeenCalledTimes(1);
    expect(harness.current.pageInfos.get("pdf-1")).toEqual({
      status: "error",
      message: "This document is no longer available to you.",
    });
  });

  it("aborts in-flight requests when an artifact leaves the canvas", () => {
    let capturedSignal: AbortSignal | undefined;
    request.mockImplementation(
      (_method: string, _url: string, options?: { signal?: AbortSignal }) => {
        capturedSignal = options?.signal;
        return new Promise(() => {});
      },
    );

    const harness = mountHarness({
      workspaceId: "ws-1",
      artifactIds: ["pdf-1"],
    });
    expect(capturedSignal?.aborted).toBe(false);

    harness.rerender({ workspaceId: "ws-1", artifactIds: [] });
    expect(capturedSignal?.aborted).toBe(true);
  });
});
