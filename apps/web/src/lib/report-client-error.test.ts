import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { reportClientError } from "./report-client-error";

afterEach(() => vi.restoreAllMocks());

describe("reportClientError", () => {
  it("logs the error with the surface that caught it", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new Error("boom");

    reportClientError(error, { boundary: "canvas card", digest: "abc" });

    expect(log).toHaveBeenCalledWith(
      "[grafy] client error in canvas card",
      error,
      { boundary: "canvas card", digest: "abc", requestId: undefined },
    );
  });

  it("carries the X-Request-ID of a failed API call", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new ApiError(500, "down", undefined, {
      requestId: "req-123",
    });

    reportClientError(error, { boundary: "route /workspaces" });

    expect(log.mock.calls[0]?.[2]).toMatchObject({ requestId: "req-123" });
  });

  it("prefers a request id the caller names", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const error = new ApiError(500, "down", undefined, {
      requestId: "from-error",
    });

    reportClientError(error, { boundary: "x", requestId: "from-context" });

    expect(log.mock.calls[0]?.[2]).toMatchObject({
      requestId: "from-context",
    });
  });

  it("never throws, even when the console does", () => {
    vi.spyOn(console, "error").mockImplementation(() => {
      throw new Error("console is gone");
    });

    expect(() =>
      reportClientError(new Error("boom"), { boundary: "x" }),
    ).not.toThrow();
  });
});
