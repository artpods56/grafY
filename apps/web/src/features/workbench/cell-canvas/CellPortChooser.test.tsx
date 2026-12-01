// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { ARTIFACT_CARD_OUTPUT_HANDLE } from "../artifacts/artifact-connections";
import { DEFAULT_NODE_WIDTH } from "../authoring/node-layout";
import { CellCanvas, type CellCanvasHandle } from "./CellCanvas";
import type {
  CellCardSurfaceData,
  CellConnectDropEmptyEvent,
} from "./cell-contracts";
import { CELL_SIZE, type CellGraph } from "./cell-model";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots) React.act(() => root.unmount());
  roots.length = 0;
  document.body.innerHTML = "";
});

// One card alone: none of its ports has anything on the canvas to join.
const LONE_GRAPH: CellGraph = {
  cards: [
    {
      id: "reader",
      title: "Reader",
      subtitle: "test.reader",
      kind: "operator",
      col: 20,
      row: 4,
      widthCells: 12,
      heightCells: 6,
      ports: [
        {
          id: "doc",
          name: "Doc",
          direction: "input",
          rowOffset: 2,
          artifactTypeId: "scalar.text",
          shape: "one",
        },
        {
          id: "text",
          name: "Text",
          direction: "output",
          rowOffset: 2,
          artifactTypeId: "scalar.text",
          shape: "one",
        },
      ],
    },
  ],
  pipes: [],
};

const SURFACES: Record<string, CellCardSurfaceData> = {
  reader: { kind: "operator", configFields: [] },
};

function openChooser(
  props: Partial<React.ComponentProps<typeof CellCanvas>> = {},
) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  let handle: CellCanvasHandle | null = null;
  React.act(() => {
    root.render(
      <CellCanvas
        graph={LONE_GRAPH}
        surfaceById={SURFACES}
        editable
        onConnect={() => {}}
        onHandleReady={(next) => {
          handle = next;
        }}
        {...props}
      />,
    );
  });
  React.act(() => handle?.openPortChooser("reader"));
}

function row(portId: string): HTMLButtonElement {
  const found = document.querySelector<HTMLButtonElement>(
    `[data-port-chooser-row="${portId}"]`,
  );
  if (!found) throw new Error(`no chooser row for ${portId}`);
  return found;
}

describe("CellPortChooser", () => {
  it("leaves a port with no match a dead end when the canvas cannot ask for a node", () => {
    openChooser();
    expect(row("doc").disabled).toBe(true);
    expect(row("text").disabled).toBe(true);
    expect(document.querySelector("[data-port-chooser-add-node]")).toBeNull();
  });

  it("asks for a node beside the card for an output with nothing to join", () => {
    const onConnectDropEmpty =
      vi.fn<(event: CellConnectDropEmptyEvent) => void>();
    openChooser({ onConnectDropEmpty });

    expect(row("text").disabled).toBe(false);
    React.act(() => row("text").click());
    const add = document.querySelector<HTMLButtonElement>(
      '[data-port-chooser-add-node="text"]',
    );
    expect(add?.textContent).toContain("Add a matching node");
    React.act(() => add?.click());

    expect(onConnectDropEmpty).toHaveBeenCalledTimes(1);
    const event = onConnectDropEmpty.mock.calls[0]![0];
    expect(event).toMatchObject({
      sourceCardId: "reader",
      sourcePortId: "text",
      direction: "downstream",
      trigger: "chooser",
    });
    // Right of the card's right edge, so the new node does not cover it.
    expect(event.worldPoint.x).toBeGreaterThan((20 + 12) * CELL_SIZE);
    expect(event.targetCell.col).toBe(
      Math.floor(event.worldPoint.x / CELL_SIZE),
    );
  });

  it("asks for a step after an artifact card's output", () => {
    const onConnectDropEmpty =
      vi.fn<(event: CellConnectDropEmptyEvent) => void>();
    openChooser({
      graph: {
        cards: [
          {
            ...LONE_GRAPH.cards[0]!,
            kind: "artifact",
            ports: [
              {
                id: ARTIFACT_CARD_OUTPUT_HANDLE,
                name: "value",
                direction: "output",
                rowOffset: 2,
                artifactTypeId: "scalar.text",
                shape: "one",
              },
            ],
          },
        ],
        pipes: [],
      },
      surfaceById: {
        reader: {
          kind: "artifact",
          previewKind: "markdown",
          artifactTypeId: "scalar.text",
          typeLabel: "Text value",
        },
      },
      onConnectDropEmpty,
    });

    // One port: the chooser opens on it, with no port list first.
    React.act(() =>
      document
        .querySelector<HTMLButtonElement>(
          `[data-port-chooser-add-node="${ARTIFACT_CARD_OUTPUT_HANDLE}"]`,
        )
        ?.click(),
    );

    expect(onConnectDropEmpty.mock.calls[0]?.[0]).toMatchObject({
      sourceCardId: "reader",
      sourcePortId: ARTIFACT_CARD_OUTPUT_HANDLE,
      direction: "downstream",
      trigger: "chooser",
    });
  });

  it("places a node for an input a node's width left of the card", () => {
    const onConnectDropEmpty =
      vi.fn<(event: CellConnectDropEmptyEvent) => void>();
    openChooser({ onConnectDropEmpty });

    React.act(() => row("doc").click());
    React.act(() =>
      document
        .querySelector<HTMLButtonElement>('[data-port-chooser-add-node="doc"]')
        ?.click(),
    );

    const event = onConnectDropEmpty.mock.calls[0]![0];
    expect(event.direction).toBe("upstream");
    expect(event.worldPoint.x + DEFAULT_NODE_WIDTH).toBeLessThan(
      20 * CELL_SIZE,
    );
  });
});
