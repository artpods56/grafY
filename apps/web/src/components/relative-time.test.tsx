// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { useRelativeClock } from "@/hooks/use-relative-clock";
import { formatDateTime } from "@/lib/i18n";
import { RelativeTime } from "./relative-time";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const dateTime = "2026-03-10T12:00:00Z";
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  vi.setSystemTime(new Date(dateTime));
  host = document.createElement("div");
  root = createRoot(host);
});

afterEach(async () => {
  await React.act(async () => root.unmount());
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("refreshes both age styles together and exposes the exact time", async () => {
  await React.act(async () =>
    root.render(
      <>
        <RelativeTime dateTime={dateTime} />
        <RelativeTime dateTime={dateTime} compact />
      </>,
    ),
  );
  const [full, compact] = host.querySelectorAll("time");
  expect(full?.textContent).toBe("now");
  expect(full?.dateTime).toBe(dateTime);
  expect(full?.title).toBe(formatDateTime(dateTime));
  expect(vi.getTimerCount()).toBe(1);

  await React.act(async () => {
    vi.advanceTimersByTime(60_000);
  });

  expect(full?.textContent).toBe("1 minute ago");
  expect(compact?.textContent).toBe("1m");

  await React.act(async () => root.render(null));

  expect(vi.getTimerCount()).toBe(0);
});

it("pauses while hidden and catches up on the visibility event", async () => {
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  await React.act(async () =>
    root.render(<RelativeTime dateTime={dateTime} />),
  );

  hidden.mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  await React.act(async () => {
    vi.advanceTimersByTime(120_000);
  });

  expect(host.textContent).toBe("now");
  expect(vi.getTimerCount()).toBe(0);

  hidden.mockReturnValue(false);
  await React.act(async () => {
    document.dispatchEvent(new Event("visibilitychange"));
  });

  expect(host.textContent).toBe("2 minutes ago");
});

it("ticks every second for active Runs", async () => {
  function ActiveRun() {
    return <span>{useRelativeClock("elapsed")}</span>;
  }
  await React.act(async () => root.render(<ActiveRun />));

  await React.act(async () => {
    vi.advanceTimersByTime(1000);
  });

  expect(host.textContent).toBe(String(Date.parse(dateTime) + 1000));
});
