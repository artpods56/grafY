// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { Progress, progressShare } from "./progress";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mountedRoots = new Set<ReturnType<typeof createRoot>>();

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
});

async function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);

  await act(async () => root.render(element));
  const bar = container.querySelector<HTMLElement>('[role="progressbar"]');
  if (!bar) throw new Error("expected a progressbar");
  return bar;
}

describe("progressShare", () => {
  it("is the finished share, clamped to 0..1", () => {
    expect(progressShare(57, 200)).toBe(0.285);
    expect(progressShare(-3, 10)).toBe(0);
    expect(progressShare(12, 10)).toBe(1);
  });

  it("is unknown for a null value or a max that is not positive", () => {
    expect(progressShare(null, 100)).toBeNull();
    expect(progressShare(3, 0)).toBeNull();
    expect(progressShare(Number.NaN, 10)).toBeNull();
  });
});

describe("Progress bar", () => {
  it("is a named progressbar whose indicator is as wide as the share", async () => {
    const bar = await mount(
      <Progress value={57} max={200} label="Read document" />,
    );

    expect(bar.tagName).toBe("DIV");
    expect(bar.className).toBe("bar");
    expect(bar.getAttribute("aria-label")).toBe("Read document");
    expect(bar.getAttribute("aria-valuenow")).toBe("57");
    expect(bar.getAttribute("aria-valuemax")).toBe("200");

    const track = bar.firstElementChild as HTMLElement;
    expect(track.className).toBe("track thin");
    const indicator = track.firstElementChild as HTMLElement;
    expect(indicator.className).toBe("indicator accentFill");
    expect(indicator.style.width).toBe("28.5%");
  });

  it("draws a 4px bar in the asked tone", async () => {
    const bar = await mount(
      <Progress
        value={1}
        max={4}
        thickness="thick"
        tone="danger"
        label="Run"
      />,
    );
    const track = bar.firstElementChild as HTMLElement;
    expect(track.className).toBe("track thick");
    expect((track.firstElementChild as HTMLElement).className).toBe(
      "indicator dangerFill",
    );
  });

  it("slides while the amount is unknown, with no value for assistive tech", async () => {
    const bar = await mount(<Progress value={null} label="Uploading" />);

    expect(bar.hasAttribute("aria-valuenow")).toBe(false);
    const indicator = bar.firstElementChild?.firstElementChild as HTMLElement;
    expect(indicator.className).toBe(
      "indicator accentFill indicatorIndeterminate",
    );
    expect(indicator.style.width).toBe("");
  });

  it("says the value text it is given", async () => {
    const bar = await mount(
      <Progress
        value={57}
        max={200}
        label="Read document"
        valueText="57 of 200 pages"
      />,
    );
    expect(bar.getAttribute("aria-valuetext")).toBe("57 of 200 pages");
  });
});

describe("Progress ring", () => {
  it("is an inline 16px ring whose arc covers the share", async () => {
    const ring = await mount(
      <Progress variant="ring" value={1} max={4} tone="info" label="Working" />,
    );

    expect(ring.tagName).toBe("SPAN");
    expect(ring.className).toBe("ring");
    expect(ring.getAttribute("aria-valuenow")).toBe("1");

    const svg = ring.querySelector("svg");
    expect(svg?.getAttribute("class")).toBe("ringSvg");
    const [track, arc] = Array.from(ring.querySelectorAll("circle"));
    expect(track?.getAttribute("class")).toBe("ringTrack");
    expect(arc?.getAttribute("class")).toBe("ringArc infoStroke");
    const circumference = Number(arc?.getAttribute("stroke-dasharray"));
    expect(circumference).toBeCloseTo(2 * Math.PI * 7);
    expect(Number(arc?.getAttribute("stroke-dashoffset"))).toBeCloseTo(
      circumference * 0.75,
    );
  });

  it("turns a quarter arc while the amount is unknown", async () => {
    const ring = await mount(
      <Progress variant="ring" value={null} label="Working" />,
    );

    expect(ring.querySelector("svg")?.getAttribute("class")).toBe(
      "ringSvg ringSpin",
    );
    const arc = ring.querySelectorAll("circle").item(1);
    const circumference = Number(arc.getAttribute("stroke-dasharray"));
    expect(Number(arc.getAttribute("stroke-dashoffset"))).toBeCloseTo(
      circumference * 0.75,
    );
  });
});
