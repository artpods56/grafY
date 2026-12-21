// @vitest-environment jsdom
import { CropErrorsContext } from "../../authoring/tiff-window-context";

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  CellNodeLiveProgress,
  OperatorCardSurfaceData,
} from "../cell-contracts";
import type { CellCardModel } from "../cell-model";
import { CellOperatorCard } from "./CellOperatorCard";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const card: CellCardModel = {
  id: "ocr",
  kind: "operator",
  title: "Document OCR",
  subtitle: "ocr.read_document",
  col: 0,
  row: 0,
  widthCells: 11,
  heightCells: 4,
  status: "working",
  ports: [
    {
      id: "scan",
      name: "Scan or PDF",
      rowOffset: 1,
      direction: "input",
      artifactTypeId: "image.raster",
      shape: "one",
      required: true,
    },
    {
      id: "engine",
      name: "OCR engine",
      rowOffset: 2,
      direction: "input",
      artifactTypeId: "ocr.document",
      shape: "one",
      required: true,
      kind: "service",
    },
    {
      id: "blocks",
      name: "Text blocks",
      rowOffset: 1,
      direction: "output",
      artifactTypeId: "ocr.document_result",
      shape: "many",
    },
    {
      id: "regions",
      name: "Boxes on the page",
      rowOffset: 2,
      direction: "output",
      artifactTypeId: "ocr.tiff_text_regions",
      shape: "many",
    },
  ],
};

const reading = {
  sequence: 1,
  message: "Reading document with Mistral…",
  current: 4,
  total: 8,
};
const parsing = {
  sequence: 2,
  message: "Parsing OCR layout…",
  current: null,
  total: null,
};
const progress: CellNodeLiveProgress = {
  latestMessage: reading.message,
  current: reading.current,
  total: reading.total,
  recentMessages: [reading],
};

let root: Root;
const onCancelRun = vi.fn();
const onCardPointerDown = vi.fn();
const onPortPointerDown = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  React.act(() => root.unmount());
  document.body.replaceChildren();
});

function render(overrides: Partial<OperatorCardSurfaceData> = {}) {
  const surface: OperatorCardSurfaceData = {
    kind: "operator",
    operatorId: card.subtitle,
    canCancel: true,
    onCancelRun,
    progress,
    ...overrides,
  };
  React.act(() => {
    root.render(
      <CellOperatorCard
        card={card}
        surface={surface}
        well="punched"
        onCardPointerDown={onCardPointerDown}
        onPortPointerDown={onPortPointerDown}
      />,
    );
  });
}

function button(selector: string) {
  const control = document.querySelector<HTMLButtonElement>(selector);
  if (!control) throw new Error(`Missing button ${selector}`);
  return control;
}

describe("Operator run status", () => {
  it("keeps a measured count through message-only events and shows those events on demand", async () => {
    render();
    const trigger = button("[data-card-live-event]");
    expect(trigger.textContent).toContain("4/8");
    expect(document.body.textContent).not.toContain(reading.message);
    render({
      progress: {
        latestMessage: parsing.message,
        current: null,
        total: null,
        recentMessages: [parsing, reading],
      },
    });
    expect(button("[data-card-live-event]")).toBe(trigger);
    expect(trigger.textContent).toContain("4/8");
    expect(document.body.textContent).not.toContain(parsing.message);
    await React.act(async () => trigger.click());
    const trail = document.querySelector("[data-card-live-trail]");
    expect(trigger.getAttribute("aria-expanded")).toBe("true");
    expect(
      [...trail!.querySelectorAll("li")].map((row) => row.textContent),
    ).toEqual([parsing.message, reading.message + "4/8"]);
    await React.act(async () => {
      button('[aria-label="Close run events"]').dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );
    });
    expect(trigger.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector("[data-card-live-trail]")).toBeNull();
  });

  it("groups repeated batch messages without losing distinct stages or measured counts", async () => {
    render({
      progress: {
        ...progress,
        recentMessages: [
          { ...parsing, sequence: 5 },
          { ...parsing, sequence: 4 },
          { ...reading, sequence: 3, current: 5 },
          { ...reading, sequence: 2 },
          { ...parsing, sequence: 1 },
        ],
      },
    });
    await React.act(async () => button("[data-card-live-event]").click());
    const events = document.querySelectorAll("[data-card-live-trail] li");
    expect(Array.from(events, (row) => row.textContent)).toEqual([
      parsing.message + " × 2",
      reading.message + "5/8",
      reading.message + "4/8",
      parsing.message,
    ]);
  });

  it("prefers mapped Run counts over per-item history and never invents a total", () => {
    render({ progress: { ...progress, current: 21, total: 200 } });
    expect(button("[data-card-live-event]").textContent).toContain("21/200");
    render({
      progress: { ...progress, current: 0, total: 0, recentMessages: [] },
    });
    expect(button("[data-card-live-event]").textContent).toBe("Working");
    expect(
      document
        .querySelector('[role="progressbar"]')
        ?.hasAttribute("aria-valuenow"),
    ).toBe(false);
  });

  it("stops a Run once without starting a drag, then keeps the button disabled during cancellation", () => {
    render();
    const cancel = button("[data-card-cancel-run]");
    React.act(() => {
      cancel.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      cancel.click();
    });
    expect(onCancelRun).toHaveBeenCalledOnce();
    expect(onCardPointerDown).not.toHaveBeenCalled();
    render({ cancelling: true, canCancel: false });
    expect(button("[data-card-live-event]").textContent).toContain(
      "Cancelling",
    );
    expect(cancel.disabled).toBe(true);
    React.act(() => cancel.click());
    expect(onCancelRun).toHaveBeenCalledOnce();
  });

  it("preserves both socket rows and the exact port passed to a connection drag", () => {
    render();
    for (const port of card.ports) {
      const label = document.querySelector(`[data-port-name="${port.id}"]`);
      expect(label?.textContent).toBe(port.name);
      expect(
        label?.closest("[data-port-row]")?.getAttribute("data-port-row"),
      ).toBe(String(port.rowOffset));
      const socket = button(`[data-port-id="${port.id}"]`);
      expect(socket.getAttribute("aria-label")).toContain(port.name);
      React.act(() => {
        socket.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
      });
      expect(onPortPointerDown).toHaveBeenLastCalledWith(
        card.id,
        port,
        expect.anything(),
      );
    }
    expect(onCardPointerDown).not.toHaveBeenCalled();
  });
});

it("shows a Single crop error and disables the detector's run action", () => {
  const reason = "2 oversized windows, first at item 3. Choose Automatic.";
  const surface: OperatorCardSurfaceData = {
    kind: "operator",
    operatorId: "ocr.detect_tiff_text",
    configFields: [
      {
        id: "strategy",
        label: "Window strategy",
        value: "Single crop",
        kind: "text",
      },
    ],
  };

  React.act(() =>
    root.render(
      <CropErrorsContext.Provider
        value={{ errors: new Map([[card.id, reason]]), retry: vi.fn() }}
      >
        <CellOperatorCard
          card={{ ...card, status: "idle" }}
          selected
          surface={surface}
          onRun={vi.fn()}
          onCardPointerDown={onCardPointerDown}
          onPortPointerDown={onPortPointerDown}
        />
      </CropErrorsContext.Provider>,
    ),
  );

  expect(document.querySelector('[role="alert"]')?.getAttribute("title")).toBe(
    reason,
  );
  expect(button('[aria-label="Run Document OCR"]').disabled).toBe(true);
});

it("offers retry instead of a size warning when a dimension read fails", () => {
  const reason = "Could not read TIFF dimensions. Retry on the detector step.";
  const retry = vi.fn();
  React.act(() =>
    root.render(
      <CropErrorsContext.Provider
        value={{ errors: new Map([[card.id, reason]]), retry }}
      >
        <CellOperatorCard
          card={{ ...card, status: "idle" }}
          selected
          surface={{ kind: "operator", operatorId: "ocr.detect_tiff_text" }}
          onRun={vi.fn()}
          onCardPointerDown={onCardPointerDown}
          onPortPointerDown={onPortPointerDown}
        />
      </CropErrorsContext.Provider>,
    ),
  );

  const action = button('[role="alert"] button');
  React.act(() => action.click());

  expect(action.textContent).toBe("Retry TIFF dimensions");
  expect(retry).toHaveBeenCalledExactlyOnceWith();
  expect(button('[aria-label="Run Document OCR"]').disabled).toBe(true);
});

it("identifies legacy operators even at rest and removes the badge on replacement", () => {
  render({ legacy: true });
  const badge = document.querySelector(
    '[title="Older version kept for existing graphs"]',
  );
  expect(badge?.textContent).toBe("Legacy");

  render({ legacy: false });
  expect(document.body.textContent).not.toContain("Legacy");
});
