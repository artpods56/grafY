// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CellOperatorCard,
  type CellOperatorCardProps,
} from "./cards/CellOperatorCard";
import {
  bindableRegistry,
  fixtureDocument,
  fixtureNode,
  instructionsProviderSpec,
  richRegistry,
  summarizeSpec,
  vectorLayerSpec,
} from "./cell-config-fixtures.test-support";
import { buildOperatorCardsAndSurfaces } from "./cell-operator-adapter";
import type { OperatorLodCardInput } from "./operator-lod";
import { useOperatorConfigLod } from "./use-operator-lod";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(() => {
  React.act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

const cards: OperatorLodCardInput[] = Array.from(
  { length: 10 },
  (_, index) => ({
    id: String(index),
    inViewport: true,
    nearViewport: true,
    immediate: false,
  }),
);

function Scene({
  zoom,
  viewMeasured = true,
  entries = cards,
  onRender,
}: {
  zoom: number;
  viewMeasured?: boolean;
  entries?: readonly OperatorLodCardInput[];
  onRender?: () => void;
}) {
  const { mode, configModeFor } = useOperatorConfigLod({
    zoom,
    viewMeasured,
    cards: entries,
  });
  onRender?.();
  return (
    <div data-mode={mode}>
      {entries
        .filter(({ id }) => configModeFor(id) === "full")
        .map(({ id }) => id)
        .join(",")}
    </div>
  );
}

function frame() {
  React.act(() => vi.advanceTimersToNextFrame());
}

describe("useOperatorConfigLod", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame"],
    });
  });

  it("opens small scenes directly and keeps them full through measurement", () => {
    const small = cards.slice(0, 4);

    React.act(() =>
      root.render(<Scene zoom={1} entries={small} viewMeasured={false} />),
    );

    expect(host.textContent).toBe("0,1,2,3");

    React.act(() => root.render(<Scene zoom={1} entries={small} />));

    expect(host.textContent).toBe("0,1,2,3");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("spreads a large initial mount over animation frames and stops when done", () => {
    React.act(() => root.render(<Scene zoom={1} />));

    expect(host.textContent).toBe("");
    expect(vi.getTimerCount()).toBe(1);

    frame();

    expect(host.textContent).toBe("0,1,2,3");

    frame();

    expect(host.textContent).toBe("0,1,2,3,4,5,6,7");

    frame();

    expect(host.textContent).toBe("0,1,2,3,4,5,6,7,8,9");
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does no extra rendering or scheduling while panning at overview zoom", () => {
    const onRender = vi.fn();
    React.act(() => root.render(<Scene zoom={0.15} onRender={onRender} />));
    const moved = cards.map((card) => ({
      ...card,
      inViewport: false,
      immediate: card.id === "5",
    }));

    React.act(() =>
      root.render(<Scene zoom={0.15} entries={moved} onRender={onRender} />),
    );

    expect(host.textContent).toBe("5");
    expect(onRender).toHaveBeenCalledTimes(2);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cancels a partial restore and starts afresh only at the upper threshold", () => {
    React.act(() => root.render(<Scene zoom={1} />));
    frame();

    React.act(() => root.render(<Scene zoom={0.32} />));

    expect(host.textContent).toBe("0,1,2,3");

    React.act(() => root.render(<Scene zoom={0.31} />));

    expect(host.textContent).toBe("");
    expect(vi.getTimerCount()).toBe(0);

    React.act(() => root.render(<Scene zoom={0.41} />));

    expect(host.firstElementChild?.getAttribute("data-mode")).toBe("summary");
    expect(vi.getTimerCount()).toBe(0);

    React.act(() => root.render(<Scene zoom={0.42} />));
    frame();

    expect(host.textContent).toBe("0,1,2,3");
  });

  it("uses the latest viewport when a pending frame runs", () => {
    React.act(() => root.render(<Scene zoom={1} />));
    const moved = cards.map((card, i) => ({
      ...card,
      inViewport: i >= 7,
      nearViewport: i > 0,
    }));

    React.act(() => root.render(<Scene zoom={1} entries={moved} />));
    frame();

    expect(host.textContent).toBe("1,7,8,9");
  });

  it("cancels the outstanding frame on unmount", () => {
    React.act(() => root.render(<Scene zoom={1} />));

    React.act(() => root.render(null));

    expect(vi.getTimerCount()).toBe(0);
  });
});

function OperatorScene({
  zoom,
  ...props
}: CellOperatorCardProps & { zoom: number }) {
  const { configModeFor } = useOperatorConfigLod({
    zoom,
    viewMeasured: true,
    cards: [
      {
        id: props.card.id,
        inViewport: true,
        nearViewport: true,
        immediate: false,
      },
    ],
  });
  return (
    <CellOperatorCard {...props} configMode={configModeFor(props.card.id)} />
  );
}

function mountOperator(
  zoom: number,
  spec = summarizeSpec,
  registry = bindableRegistry,
) {
  const { cards, surfaces } = buildOperatorCardsAndSurfaces(
    fixtureDocument([fixtureNode("node", spec)]),
    registry,
    {},
  );
  const surface = surfaces.get("node");
  if (surface?.kind !== "operator") throw new Error("Missing operator surface");
  const onConfigChange = vi.fn();
  const setZoom = (next: number) =>
    React.act(() => {
      root.render(
        <OperatorScene
          zoom={next}
          card={cards[0]!}
          surface={surface}
          onConfigChange={onConfigChange}
        />,
      );
    });
  setZoom(zoom);
  return { setZoom, onConfigChange };
}

describe("operator config across zoom changes", () => {
  it("removes the dense controls and most config elements at overview zoom", () => {
    const { setZoom } = mountOperator(1, vectorLayerSpec, richRegistry);
    const config = host.querySelector("[data-config-lod]")!;
    const fullCount = config.querySelectorAll("*").length;

    setZoom(0.15);

    const summaryCount = config.querySelectorAll("*").length;
    expect(config.getAttribute("data-config-lod")).toBe("summary");
    expect(
      config.querySelectorAll("input,textarea,select,button"),
    ).toHaveLength(1);
    expect(summaryCount).toBeLessThan(fullCount / 5);
  });

  it("leaves the summary reachable by keyboard and focuses the first control on request", () => {
    mountOperator(0.15);
    const edit = host.querySelector<HTMLButtonElement>(
      '[aria-label="Edit Summarize configuration"]',
    )!;
    const onKey = vi.fn();
    document.body.addEventListener("keydown", onKey, { once: true });
    React.act(() => edit.focus());

    React.act(() => {
      edit.dispatchEvent(
        new KeyboardEvent("keydown", { key: "f", bubbles: true }),
      );
      edit.click();
    });

    const input = host.querySelector<HTMLInputElement>(
      '[data-config-field="instructions"] input',
    )!;
    document.body.removeEventListener("keydown", onKey);
    expect(onKey).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(input);

    React.act(() => input.blur());

    expect(host.querySelector('[data-config-lod="summary"]')).not.toBeNull();
  });

  it("retains a pending draft through zoom-out and commits once on blur", () => {
    const { setZoom, onConfigChange } = mountOperator(1);
    const input = host.querySelector<HTMLInputElement>(
      '[data-config-field="instructions"] input',
    )!;
    React.act(() => input.focus());
    React.act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, "uncommitted");
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });

    setZoom(0.15);

    expect(document.activeElement).toBe(input);
    expect(input.value).toBe("uncommitted");
    expect(onConfigChange).not.toHaveBeenCalled();

    React.act(() => input.blur());

    expect(onConfigChange).toHaveBeenCalledExactlyOnceWith(
      "node",
      "instructions",
      "uncommitted",
    );
    expect(host.querySelector('[data-config-lod="summary"]')).not.toBeNull();
  });

  it.each([
    ["aria-expanded", "true"],
    ["data-popup-open", ""],
  ])(
    "waits for the popup marked by %s to close before collapsing",
    async (attribute, value) => {
      const { setZoom } = mountOperator(1);
      const trigger = host.querySelector<HTMLElement>(
        "[data-config-band] input",
      )!;
      trigger.setAttribute(attribute, value);

      setZoom(0.15);

      expect(trigger.isConnected).toBe(true);

      await React.act(async () => trigger.removeAttribute(attribute));

      expect(host.querySelector('[data-config-lod="summary"]')).not.toBeNull();
    },
  );

  it("keeps a focused portal editor mounted when zooming out", async () => {
    const { setZoom } = mountOperator(1, instructionsProviderSpec);
    const expand = host.querySelector<HTMLButtonElement>(
      '[aria-label="Expand System instructions"]',
    )!;
    React.act(() => expand.focus());
    await React.act(async () => expand.click());
    const editor = document.querySelector<HTMLTextAreaElement>(
      "[data-workbench-modal] textarea",
    )!;
    React.act(() => editor.focus());

    setZoom(0.15);

    expect(editor.isConnected).toBe(true);
    expect(document.activeElement).toBe(editor);
    expect(host.querySelector('[data-config-lod="full"]')).not.toBeNull();

    const cancel = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "[data-workbench-modal] button",
      ),
    ].find((button) => button.textContent === "Cancel")!;
    React.act(() => cancel.focus());

    expect(cancel.isConnected).toBe(true);

    await React.act(async () => cancel.click());
    React.act(() => expand.blur());

    expect(editor.isConnected).toBe(false);
    expect(host.querySelector('[data-config-lod="summary"]')).not.toBeNull();
  });
});
