// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ARTIFACT_ORIGIN_EDGE_TYPE,
  type ArtifactOriginEdge,
} from "../artifacts/artifact-origin-edge";
import {
  ARTIFACT_CARD_EDGE_TYPE,
  type ArtifactCardEdge,
} from "../artifacts/card-presentation";
import type { WorkflowEdge } from "../authoring/types";
import { CellCanvasProvider } from "./CellCanvasContext";
import type { CellViewportApi } from "./cell-contracts";
import { CellPipeInspector, type CellInspectedPipe } from "./CellPipeInspector";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

function renderInspector(
  pipe: CellInspectedPipe,
  overrides: Partial<React.ComponentProps<typeof CellPipeInspector>> = {},
  viewportApi: CellViewportApi | null = null,
) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const props: React.ComponentProps<typeof CellPipeInspector> = {
    pipe,
    anchor: { x: 400, y: 200 },
    editable: true,
    onClose: vi.fn(),
    onUpdateWorkflowEdge: vi.fn(),
    onUpdateOriginCollectionMode: vi.fn(),
    onUpdateCardEdge: vi.fn(),
    onRemovePipe: vi.fn(),
    ...overrides,
  };
  React.act(() => {
    root.render(
      <CellCanvasProvider viewportApi={viewportApi}>
        <CellPipeInspector {...props} />
      </CellCanvasProvider>,
    );
  });
  return { container, props };
}

function buttonWithText(
  container: HTMLElement,
  text: string,
): HTMLButtonElement {
  const match = Array.from(container.querySelectorAll("button")).find((btn) =>
    btn.textContent?.includes(text),
  );
  if (!match) throw new Error(`No button matching ${text}`);
  return match;
}

/** A `SegmentedControl` segment is a `role="radio"`, never a `<button>`. */
function radioWithText(container: HTMLElement, text: string): HTMLElement {
  const match = Array.from(
    container.querySelectorAll<HTMLElement>('[role="radio"]'),
  ).find((radio) => radio.textContent?.includes(text));
  if (!match) throw new Error(`No radio matching ${text}`);
  return match;
}

describe("CellPipeInspector", () => {
  it("edits workflow enabled state, collection mode, feed routes, and removal", () => {
    const workflowEdge: WorkflowEdge = {
      id: "edge-1",
      source: "n1",
      sourcePort: "document",
      target: "n2",
      targetPort: "input",
      data: {
        enabled: true,
        collectionMode: "direct",
        projection: undefined,
        conversionPath: [],
        allowedCollectionModes: ["direct", "map"],
        routeOptions: [
          {
            conversionPath: [],
            conversionTitles: [],
          },
          {
            projection: { path: ["title"] },
            projectionTitle: "Title",
            conversionPath: [{ id: "csv.to_table", version: 1 }],
            conversionTitles: ["CSV → Table"],
          },
        ],
      },
    };
    const { container, props } = renderInspector({
      kind: "workflow",
      edge: workflowEdge,
    });

    expect(
      container
        .querySelector('[role="dialog"]')
        ?.getAttribute("data-cell-pipe-inspector"),
    ).toBe("edge-1");

    const enabledSwitch = container.querySelector('[role="switch"]');
    expect(enabledSwitch?.getAttribute("aria-checked")).toBe("true");
    React.act(() => {
      enabledSwitch?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    });
    expect(props.onUpdateWorkflowEdge).toHaveBeenCalledWith("edge-1", {
      enabled: false,
    });

    React.act(() => {
      radioWithText(container, "Each item (map)").click();
    });
    expect(props.onUpdateWorkflowEdge).toHaveBeenCalledWith("edge-1", {
      collectionMode: "map",
    });

    React.act(() => {
      buttonWithText(container, "Title → CSV → Table").click();
    });
    expect(props.onUpdateWorkflowEdge).toHaveBeenCalledWith("edge-1", {
      route: {
        projection: { path: ["title"] },
        conversionPath: [{ id: "csv.to_table", version: 1 }],
      },
    });

    React.act(() => {
      buttonWithText(container, "Remove connection").click();
    });
    expect(props.onRemovePipe).toHaveBeenCalledWith("edge-1");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("shows compatibility issues and disables route controls while allowing removal", () => {
    const workflowEdge: WorkflowEdge = {
      id: "edge-bad",
      source: "n1",
      sourcePort: "document",
      target: "n2",
      targetPort: "input",
      data: {
        enabled: true,
        collectionMode: "direct",
        allowedCollectionModes: ["direct", "map"],
        compatibilityIssues: ["Target port missing"],
      },
    };
    const { container, props } = renderInspector({
      kind: "workflow",
      edge: workflowEdge,
    });

    expect(container.textContent).toContain("Target port missing");
    expect(
      container.querySelector('[role="switch"]')?.getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      radioWithText(container, "Each item (map)").getAttribute("aria-disabled"),
    ).toBe("true");
    expect(buttonWithText(container, "Remove connection").disabled).toBe(false);

    React.act(() => {
      buttonWithText(container, "Remove connection").click();
    });
    expect(props.onRemovePipe).toHaveBeenCalledWith("edge-bad");
  });

  it("asks whether calls keep a held value only inside a Graph", () => {
    const edge: ArtifactOriginEdge = {
      id: "artifact-origin:o1:v1",
      source: "v1",
      target: "n1",
      targetPort: "text",
      data: { originId: "o1", collectionMode: "map" },
    };
    const onUpdateOriginRole = vi.fn();

    const { container, props } = renderInspector(
      { kind: "origin", edge },
      {
        originRole: { role: "example", graphName: "Read a scan" },
        onUpdateOriginRole,
      },
    );
    const loose = renderInspector({ kind: "origin", edge }).container;

    const section = container.querySelector('[data-origin-role="example"]');
    expect(section?.textContent).toContain(
      "When “Read a scan” is used as a step",
    );
    expect(radioWithText(container, "Example").ariaChecked).toBe("true");
    React.act(() => radioWithText(container, "Constant").click());
    expect(onUpdateOriginRole).toHaveBeenCalledWith("o1", "constant");
    expect(props.onUpdateOriginCollectionMode).not.toHaveBeenCalled();
    expect(loose.querySelector("[data-origin-role]")).toBeNull();
  });

  it("edits origin collection mode and disconnects origin pipes", () => {
    const originEdge: ArtifactOriginEdge = {
      id: "artifact-origin:o1:v1",
      type: ARTIFACT_ORIGIN_EDGE_TYPE,
      source: "v1",
      target: "n1",
      targetPort: "input",
      data: {
        originId: "o1",
        collectionMode: "direct",
        allowedCollectionModes: ["direct", "map"],
      },
    };
    const { container, props } = renderInspector({
      kind: "origin",
      edge: originEdge,
    });

    React.act(() => {
      radioWithText(container, "Each item (map)").click();
    });
    expect(props.onUpdateOriginCollectionMode).toHaveBeenCalledWith(
      "o1",
      "map",
    );

    React.act(() => {
      buttonWithText(container, "Disconnect").click();
    });
    expect(props.onRemovePipe).toHaveBeenCalledWith("artifact-origin:o1:v1");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("updates card feed projection and unlinks while keeping a snapshot", () => {
    const cardEdge: ArtifactCardEdge = {
      id: "card-link-1",
      type: ARTIFACT_CARD_EDGE_TYPE,
      source: "n1",
      target: "v1",
      data: {
        sourcePortName: "output",
        routeOptions: [
          { conversionPath: [], conversionTitles: [] },
          {
            projection: { path: ["summary"] },
            projectionTitle: "Summary",
            conversionPath: [],
            conversionTitles: [],
          },
        ],
      },
    };
    const { container, props } = renderInspector({
      kind: "card",
      edge: cardEdge,
    });

    React.act(() => {
      buttonWithText(container, "Summary").click();
    });
    expect(props.onUpdateCardEdge).toHaveBeenCalledWith("card-link-1", {
      projection: { path: ["summary"] },
    });

    const footer = container.querySelector("[data-card-remove-action]");
    expect(footer?.getAttribute("data-card-remove-action")).toBe("keep");
    expect(
      container.querySelector("[data-card-remove-hint]")?.textContent,
    ).toBe(
      "Keeps the current output as a Project snapshot on the canvas (not saved to Library).",
    );
    expect(container.textContent).not.toContain("Remove link");

    React.act(() => {
      buttonWithText(container, "Unlink (keep snapshot)").click();
    });
    expect(props.onRemovePipe).toHaveBeenCalledWith("card-link-1");
    expect(props.onClose).toHaveBeenCalledTimes(1);
  });

  it("words a card feed removal the way its caller describes it", () => {
    const cardEdge: ArtifactCardEdge = {
      id: "card-link-2",
      type: ARTIFACT_CARD_EDGE_TYPE,
      source: "n1",
      target: "v2",
      data: { sourcePortName: "decisions", routeOptions: [] },
    };

    const empty = renderInspector(
      { kind: "card", edge: cardEdge },
      {
        cardRemoveAction: {
          label: "Remove empty preview",
          hint: "No output yet — removes this empty preview card.",
          destructive: true,
        },
      },
    );
    expect(
      empty.container
        .querySelector("[data-card-remove-action]")
        ?.getAttribute("data-card-remove-action"),
    ).toBe("destructive");
    expect(
      empty.container.querySelector("[data-card-remove-hint]")?.textContent,
    ).toBe("No output yet — removes this empty preview card.");
    expect(empty.container.textContent).not.toContain("Project snapshot");
    React.act(() => {
      buttonWithText(empty.container, "Remove empty preview").click();
    });
    expect(empty.props.onRemovePipe).toHaveBeenCalledWith("card-link-2");
    expect(empty.props.onClose).toHaveBeenCalledTimes(1);

    const silentDestructive = renderInspector(
      { kind: "card", edge: cardEdge },
      {
        cardRemoveAction: {
          label: "Remove empty preview",
          destructive: true,
        },
      },
    );
    expect(
      silentDestructive.container.querySelector("[data-card-remove-hint]"),
    ).toBeNull();

    const unlink = renderInspector(
      { kind: "card", edge: cardEdge },
      { cardRemoveAction: { label: "Unlink preview" } },
    );
    expect(
      unlink.container
        .querySelector("[data-card-remove-action]")
        ?.getAttribute("data-card-remove-action"),
    ).toBe("keep");
    expect(
      unlink.container.querySelector("[data-card-remove-hint]")?.textContent,
    ).toContain("Project snapshot");
    React.act(() => {
      buttonWithText(unlink.container, "Unlink preview").click();
    });
    expect(unlink.props.onRemovePipe).toHaveBeenCalledWith("card-link-2");
    expect(unlink.props.onClose).toHaveBeenCalledTimes(1);
  });

  it("uses viewport worldToScreen, closes on Escape and close button", () => {
    const onClose = vi.fn();
    const originEdge: ArtifactOriginEdge = {
      id: "origin-edge",
      type: ARTIFACT_ORIGIN_EDGE_TYPE,
      source: "v1",
      target: "n1",
      targetPort: "input",
      data: { originId: "o1" },
    };
    const viewportApi: CellViewportApi = {
      viewport: { x: 0, y: 0, zoom: 1 },
      screenToWorld: (x, y) => ({ x, y }),
      worldToScreen: ({ x, y }) => ({ x: x + 100, y: y + 50 }),
      zoomAtCenter: vi.fn(),
      zoomBy: vi.fn(),
      fitRect: vi.fn(),
      viewAt: vi.fn(() => ({ x: 0, y: 0, zoom: 1 })),
    };

    const { container } = renderInspector(
      { kind: "origin", edge: originEdge },
      { anchor: { x: 300, y: 150 }, onClose },
      viewportApi,
    );

    const dialog = container.querySelector<HTMLElement>('[role="dialog"]');
    // screen = (400, 200); left = 400 - 264/2 = 268px; top = 200 + 16 = 216px
    expect(dialog?.style.left).toBe("268px");
    expect(dialog?.style.top).toBe("216px");

    React.act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    React.act(() => {
      container
        .querySelector<HTMLButtonElement>(
          '[aria-label="Close connection editor"]',
        )
        ?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("renders the engine input preview action on service workflow edges", () => {
    const onInspect = vi.fn();
    const onClose = vi.fn();
    const serviceEdge: WorkflowEdge = {
      id: "edge-service",
      source: "vlm-1",
      sourcePort: "recognizer",
      target: "read-1",
      targetPort: "recognizer",
      data: { enabled: true, collectionMode: "direct" },
    };

    const { container } = renderInspector(
      { kind: "workflow", edge: serviceEdge },
      {
        onClose,
        servicePreview: {
          summary: "Up to 16 crops/sheet · max 1536 px · 4 parallel",
          hint: "Preview the exact contact sheets and prompt sent to the model.",
          actionLabel: "Inspect sheets & prompt",
          onInspect,
        },
      },
    );

    expect(
      container.querySelector("[data-service-pipe-preview]")?.textContent,
    ).toContain("Up to 16 crops/sheet");

    React.act(() => {
      buttonWithText(container, "Inspect sheets & prompt").click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onInspect).toHaveBeenCalledTimes(1);
  });
});
