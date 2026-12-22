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
import {
  OPERATOR_LOD_HOVER_INTENT_MS,
  OPERATOR_LOD_SETTLE_MS,
  type OperatorLodCardInput,
} from "./operator-lod";
import {
  useOperatorConfigLod,
  type OperatorLodStore,
} from "./use-operator-lod";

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

function CardProbe({
  id,
  store,
  onCardRender,
}: {
  id: string;
  store: OperatorLodStore;
  onCardRender?: (id: string) => void;
}) {
  const mode = React.useSyncExternalStore(
    React.useCallback((cb) => store.subscribeCard(id, cb), [store, id]),
    () => store.getCardMode(id),
    () => store.getCardMode(id),
  );
  onCardRender?.(id);
  return mode === "full" ? <span data-full={id}>{id}</span> : null;
}

function Scene({
  zoom,
  passive = zoom < 0.5,
  viewMeasured = true,
  entries = cards,
  cameraKey,
  settleMs = OPERATOR_LOD_SETTLE_MS,
  hoverIntentMs = OPERATOR_LOD_HOVER_INTENT_MS,
  onRender,
  onCardRender,
  onStore,
}: {
  zoom: number;
  passive?: boolean;
  viewMeasured?: boolean;
  entries?: readonly OperatorLodCardInput[];
  cameraKey?: string;
  settleMs?: number;
  hoverIntentMs?: number;
  onRender?: () => void;
  onCardRender?: (id: string) => void;
  onStore?: (store: OperatorLodStore) => void;
}) {
  const store = useOperatorConfigLod({
    zoom,
    passive,
    viewMeasured,
    cards: entries,
    cameraKey,
    settleMs,
    hoverIntentMs,
  });
  const mode = React.useSyncExternalStore(
    store.subscribeMode,
    store.getMode,
    store.getMode,
  );
  onStore?.(store);
  onRender?.();
  return (
    <div data-mode={mode}>
      {entries.map(({ id }) => (
        <CardProbe key={id} id={id} store={store} onCardRender={onCardRender} />
      ))}
    </div>
  );
}

const fullIds = () =>
  [...host.querySelectorAll<HTMLElement>("[data-full]")].map(
    (el) => el.dataset.full,
  );

function frame() {
  React.act(() => vi.advanceTimersToNextFrame());
}

function advance(ms: number) {
  React.act(() => vi.advanceTimersByTime(ms));
}

describe("useOperatorConfigLod", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "setTimeout",
        "clearTimeout",
      ],
    });
  });

  it("opens small scenes directly and keeps them full through measurement", () => {
    const small = cards.slice(0, 4);

    React.act(() =>
      root.render(<Scene zoom={1} entries={small} viewMeasured={false} />),
    );

    expect(fullIds()).toEqual(["0", "1", "2", "3"]);

    React.act(() => root.render(<Scene zoom={1} entries={small} />));

    expect(fullIds()).toEqual(["0", "1", "2", "3"]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("hydrates large scenes in two-card frames without re-rendering the parent scene", () => {
    const onSceneRender = vi.fn();
    React.act(() => root.render(<Scene zoom={1} onRender={onSceneRender} />));

    expect(fullIds()).toEqual([]);
    expect(onSceneRender).toHaveBeenCalledTimes(1);

    frame();
    expect(fullIds()).toEqual(["0", "1"]);

    frame();
    expect(fullIds()).toEqual(["0", "1", "2", "3"]);

    // Parent Scene never re-rendered during batch hydration.
    expect(onSceneRender).toHaveBeenCalledTimes(1);
  });

  it("freezes additions and removals during camera motion and resumes after settling", () => {
    React.act(() => root.render(<Scene zoom={1} cameraKey="0,0,1" />));
    frame();
    frame();
    expect(fullIds()).toEqual(["0", "1", "2", "3"]);

    // Crossing below simplify zoom while moving must not collapse mid-zoom.
    React.act(() => root.render(<Scene zoom={0.6} cameraKey="10,0,0.6" />));
    frame();
    expect(fullIds()).toEqual(["0", "1", "2", "3"]);

    // Another camera frame resets the settle window.
    advance(OPERATOR_LOD_SETTLE_MS - 20);
    React.act(() => root.render(<Scene zoom={0.4} cameraKey="20,0,0.4" />));
    expect(fullIds()).toEqual(["0", "1", "2", "3"]);

    // Once the camera settles, removals run within the collapse budget (3/frame).
    advance(OPERATOR_LOD_SETTLE_MS);
    frame();
    expect(fullIds()).toHaveLength(1);

    frame();
    expect(fullIds()).toEqual([]);
  });

  it("warms only the hovered card after hover intent at reading zoom and cancels quick sweeps", () => {
    let store!: OperatorLodStore;
    const onSceneRender = vi.fn();
    React.act(() =>
      root.render(
        <Scene
          zoom={0.6}
          passive={false}
          onRender={onSceneRender}
          onStore={(s) => {
            store = s;
          }}
        />,
      ),
    );

    expect(fullIds()).toEqual([]);
    expect(onSceneRender).toHaveBeenCalledTimes(1);

    // Sweeping past card 2 faster than hover intent mounts nothing.
    React.act(() => store.setHoveredCard("2"));
    advance(OPERATOR_LOD_HOVER_INTENT_MS - 10);
    React.act(() => store.clearHoveredCard("2"));
    advance(OPERATOR_LOD_HOVER_INTENT_MS);
    expect(fullIds()).toEqual([]);

    // Resting on card 4 warms only card 4 without re-rendering Scene.
    React.act(() => store.setHoveredCard("4"));
    advance(OPERATOR_LOD_HOVER_INTENT_MS);
    expect(fullIds()).toEqual(["4"]);
    expect(onSceneRender).toHaveBeenCalledTimes(1);

    // Explicit warmCard (pointerdown) mounts immediately without waiting.
    React.act(() => store.warmCard("7"));
    expect(fullIds()).toEqual(["4", "7"]);
    expect(onSceneRender).toHaveBeenCalledTimes(1);
  });

  it("respects large-scene 72/78% hysteresis once settled", () => {
    React.act(() =>
      root.render(<Scene zoom={0.78} settleMs={0} cameraKey="a" />),
    );
    frame();
    expect(fullIds()).toEqual(["0", "1"]);

    React.act(() =>
      root.render(<Scene zoom={0.72} settleMs={0} cameraKey="b" />),
    );
    expect(host.firstElementChild?.getAttribute("data-mode")).toBe("full");

    React.act(() =>
      root.render(<Scene zoom={0.71} settleMs={0} cameraKey="c" />),
    );
    expect(host.firstElementChild?.getAttribute("data-mode")).toBe("summary");

    React.act(() =>
      root.render(<Scene zoom={0.77} settleMs={0} cameraKey="d" />),
    );
    expect(host.firstElementChild?.getAttribute("data-mode")).toBe("summary");

    React.act(() =>
      root.render(<Scene zoom={0.78} settleMs={0} cameraKey="e" />),
    );
    expect(host.firstElementChild?.getAttribute("data-mode")).toBe("full");
  });

  it("cancels outstanding timers and frames on unmount", () => {
    React.act(() => root.render(<Scene zoom={1} />));

    React.act(() => root.render(null));

    expect(vi.getTimerCount()).toBe(0);
  });

  it("stays active across React.StrictMode double-effect cycles", () => {
    React.act(() =>
      root.render(
        <React.StrictMode>
          <Scene zoom={1} />
        </React.StrictMode>,
      ),
    );

    frame();

    expect(fullIds()).toEqual(["0", "1"]);
  });
});

function OperatorScene({
  zoom,
  ...props
}: CellOperatorCardProps & { zoom: number }) {
  const store = useOperatorConfigLod({
    zoom,
    passive: zoom < 0.5,
    viewMeasured: true,
    settleMs: 0,
    cards: [
      {
        id: props.card.id,
        inViewport: true,
        nearViewport: true,
        immediate: false,
      },
    ],
  });
  return <CellOperatorCard {...props} configLodStore={store} />;
}

function mountOperator(
  zoom: number,
  spec = summarizeSpec,
  registry = bindableRegistry,
) {
  const { cards: builtCards, surfaces } = buildOperatorCardsAndSurfaces(
    fixtureDocument([fixtureNode("node", spec)]),
    registry,
    {},
  );
  const surface = surfaces.get("node");
  if (surface?.kind !== "operator") throw new Error("Missing operator surface");
  const onConfigChange = vi.fn();
  const setZoom = (next: number) => {
    React.act(() => {
      root.render(
        <OperatorScene
          zoom={next}
          card={builtCards[0]!}
          surface={surface}
          onConfigChange={onConfigChange}
        />,
      );
    });
    if (vi.isFakeTimers()) {
      React.act(() => vi.advanceTimersToNextFrame());
    }
  };
  setZoom(zoom);
  return { setZoom, onConfigChange };
}

describe("operator config across zoom changes", () => {
  beforeEach(() => {
    vi.useFakeTimers({
      toFake: [
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "setTimeout",
        "clearTimeout",
      ],
    });
  });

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

  it("does not mistake an open object disclosure for a popup when collapsing", () => {
    const { setZoom } = mountOperator(1);
    const trigger = host.querySelector<HTMLElement>(
      "[data-config-band] input",
    )!;
    trigger.setAttribute("data-config-disclosure", "true");
    trigger.setAttribute("aria-expanded", "true");

    setZoom(0.15);

    expect(host.querySelector('[data-config-lod="summary"]')).not.toBeNull();
  });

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
