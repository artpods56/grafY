import { describe, expect, it } from "vitest";

import { graphLoadState } from "./graph-load-model";

const LOADING = {
  documentLoaded: false,
  catalogFailed: false,
  opening: false,
  openFailed: false,
  roomStatus: "connecting",
} as const;

describe("graphLoadState", () => {
  it("is loading until the document is there", () => {
    expect(graphLoadState(LOADING)).toBe("loading");
    expect(graphLoadState({ ...LOADING, documentLoaded: true })).toBe("ready");
  });

  it.each([
    ["the step catalog failed", { catalogFailed: true }],
    ["the room stopped", { roomStatus: "stopped" }],
    ["the open request failed", { openFailed: true }],
  ] as const)("has failed when %s", (_name, change) => {
    expect(graphLoadState({ ...LOADING, ...change })).toBe("failed");
  });

  it("is loading again while a new request is on its way", () => {
    const state = graphLoadState({
      ...LOADING,
      openFailed: true,
      opening: true,
    });

    expect(state).toBe("loading");
  });

  it("keeps a loaded Graph on the canvas when its room drops", () => {
    const state = graphLoadState({
      ...LOADING,
      documentLoaded: true,
      roomStatus: "stopped",
    });

    expect(state).toBe("ready");
  });
});
