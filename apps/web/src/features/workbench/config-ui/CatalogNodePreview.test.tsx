// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { NodeRegistry, Port } from "@/lib/api";
import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

import {
  CATALOG_PREVIEW_HEADER_HEIGHT,
  CATALOG_PREVIEW_PLATE_BORDER,
  CATALOG_PREVIEW_RAIL_PADDING,
  CATALOG_PREVIEW_ROW_HEIGHT,
  CATALOG_PREVIEW_SOCKET_INSET,
  CATALOG_PREVIEW_WIDTH,
  CatalogNodePreview,
  catalogPreviewInputHandleOffset,
  catalogPreviewOutputHandleOffset,
  portKey,
} from "./CatalogNodePreview";

const roots: Root[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function port(
  name: string,
  direction: Port["direction"],
  artifactTypeId: string,
): Port {
  return artifactPortFixture({
    name,
    title: name[0]?.toUpperCase() + name.slice(1),
    description: `${name} port`,
    direction,
    artifact_type: { id: artifactTypeId, schema_version: 1 },
  });
}

const INPUT = port("payload", "input", "scalar.text");
const OUTPUT = port("result", "output", "scalar.text");

const SPEC = nodeSpecFixture({
  operator_id: "text.transform",
  plugin_slug: "builtin",
  title: "Transform text",
  description: "Transform text description",
  inputs: [INPUT],
  outputs: [OUTPUT],
});

const REGISTRY = {
  plugins: [],
  artifact_types: [],
  artifact_conversions: [],
  nodes: [],
} as unknown as NodeRegistry;

function renderPreview(element: React.ReactElement): HTMLElement {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  roots.push(root);
  React.act(() => root.render(element));
  return container;
}

function portTabs(container: HTMLElement): HTMLButtonElement[] {
  return [
    ...container.querySelectorAll<HTMLButtonElement>(
      'button[aria-label^="Show nodes that work with "]',
    ),
  ];
}

describe("CatalogNodePreview", () => {
  it("marks the chosen port as a pressed tab and reports the next one", () => {
    const onSelectPort = vi.fn();
    const container = renderPreview(
      <CatalogNodePreview
        spec={SPEC}
        registry={REGISTRY}
        fields={[]}
        selectedPortKey={portKey(INPUT)}
        onSelectPort={onSelectPort}
      />,
    );

    const tabs = portTabs(container);
    expect(tabs.map((tab) => tab.getAttribute("aria-label"))).toEqual([
      "Show nodes that work with Payload",
      "Show nodes that work with Result",
    ]);
    expect(tabs.map((tab) => tab.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
    ]);

    const next = tabs[1];
    if (!next) throw new Error("the preview shows the node's output port");
    React.act(() => next.click());

    expect(onSelectPort).toHaveBeenCalledWith(
      expect.objectContaining({ name: "result" }),
    );
  });

  it("shows the chosen port without a control where nothing can be chosen", () => {
    const container = renderPreview(
      <CatalogNodePreview
        spec={SPEC}
        registry={REGISTRY}
        fields={[]}
        selectedPortKey={portKey(INPUT)}
      />,
    );

    // The same accent tint as the interactive preview, so a chosen port reads
    // the same whether or not it can be clicked.
    expect(portTabs(container)).toHaveLength(0);
    const chosen = container.querySelector('[class~="previewTabSelected"]');
    expect(chosen?.textContent).toContain("Payload");
    expect(chosen?.tagName).toBe("SPAN");
  });

  it("places each ghost socket on the shared row centre", () => {
    const inputs = [0, 1, 2].map((index) =>
      port(`in-${index}`, "input", "scalar.text"),
    );
    const outputs = [0, 1, 2].map((index) =>
      port(`out-${index}`, "output", "scalar.text"),
    );
    const spec = nodeSpecFixture({
      operator_id: "text.stack",
      title: "Stack",
      inputs,
      outputs,
    });
    for (const index of [0, 1, 2]) {
      const y =
        CATALOG_PREVIEW_HEADER_HEIGHT +
        CATALOG_PREVIEW_PLATE_BORDER +
        CATALOG_PREVIEW_RAIL_PADDING +
        index * CATALOG_PREVIEW_ROW_HEIGHT +
        CATALOG_PREVIEW_ROW_HEIGHT / 2;
      expect(
        catalogPreviewInputHandleOffset(spec, inputs[index]?.name),
      ).toEqual({ x: CATALOG_PREVIEW_SOCKET_INSET, y });
      expect(
        catalogPreviewOutputHandleOffset(spec, outputs[index]?.name),
      ).toEqual({ x: CATALOG_PREVIEW_WIDTH - CATALOG_PREVIEW_SOCKET_INSET, y });
    }
  });

  it("draws inside-plate sockets and leaves the inspector's placeholders off the ghost", () => {
    const sink = nodeSpecFixture({
      operator_id: "text.sink",
      title: "Sink",
      inputs: [INPUT],
      outputs: [],
    });
    const container = renderPreview(
      <CatalogNodePreview
        spec={sink}
        registry={REGISTRY}
        fields={[
          {
            name: "model",
            title: "Model",
            type: "string",
            required: false,
            nullable: false,
          },
        ]}
        variant="canvas-ghost"
        onSelectPort={vi.fn()}
        renderPortSocket={(port) => (
          <span data-ghost-socket={port.name}>socket</span>
        )}
      />,
    );

    expect(portTabs(container)).toHaveLength(0);
    expect(container.textContent).not.toContain("Start");
    expect(container.textContent).not.toContain("End");
    expect(container.textContent).not.toContain("Model");
    expect(container.textContent).toContain("Payload");
    const socket = container.querySelector('[data-preview-socket="payload"]');
    const offset = catalogPreviewInputHandleOffset(sink, "payload");
    expect(socket?.querySelector("[data-ghost-socket]")).not.toBeNull();
    expect((socket as HTMLElement | null)?.style.left).toBe(`${offset.x}px`);
    expect((socket as HTMLElement | null)?.style.top).toBe(`${offset.y}px`);
  });
});
