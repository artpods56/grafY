// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { AuthoredGraphDocument } from "../../authoring/graph-document";
import {
  bindableRegistry,
  configEdge,
  configOrigin,
  fixtureNode,
  instructionsProviderSpec,
  summarizeSpec,
  textSourceSpec,
} from "../cell-config-fixtures.test-support";
import {
  buildOperatorCardsAndSurfaces,
  graphCommandsFromConfigUnbind,
} from "../cell-operator-adapter";
import { CellOperatorCard } from "./CellOperatorCard";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const roots: ReturnType<typeof createRoot>[] = [];

afterEach(() => {
  React.act(() => {
    for (const root of roots.splice(0)) root.unmount();
  });
  document.body.replaceChildren();
});

const notes = fixtureNode("notes", textSourceSpec);

function documentOf(
  nodes: AuthoredGraphDocument["nodes"],
  edges: AuthoredGraphDocument["edges"] = [],
  origins: AuthoredGraphDocument["origins"] = [],
): AuthoredGraphDocument {
  return { name: "Fixture", nodes, edges, origins, agents: [] };
}

/**
 * Mounts the card a node draws, and redraws it from whatever document the
 * test hands `render` next, the way the canvas does after a command.
 */
function mount(
  nodeId: string,
  document: AuthoredGraphDocument,
  onUnbindConfigField?: (cardId: string, fieldId: string) => void,
) {
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const render = (next: AuthoredGraphDocument) => {
    const { cards, surfaces } = buildOperatorCardsAndSurfaces(
      next,
      bindableRegistry,
    );
    const surface = surfaces.get(nodeId);
    const card = cards.find(({ id }) => id === nodeId);
    if (surface?.kind !== "operator" || !card) throw new Error("operator");
    React.act(() => {
      root.render(
        <CellOperatorCard
          card={card}
          surface={surface}
          selected
          dragging={false}
          onConfigChange={() => {}}
          onUnbindConfigField={onUnbindConfigField}
        />,
      );
    });
  };
  render(document);
  return { container, render };
}

function fieldCell(container: Element, fieldId: string) {
  return container.querySelector<HTMLElement>(
    `[data-config-field="${fieldId}"]`,
  );
}

describe("CellOperatorCard: settings an edge or an origin may fill", () => {
  it("keeps an open setting's editor, a drop target and a quiet socket, with no port tab", () => {
    const { container } = mount(
      "summarize",
      documentOf([fixtureNode("summarize", summarizeSpec)]),
    );
    const cell = fieldCell(container, "max_words");
    expect(cell?.dataset.inputNodeId).toBe("summarize");
    expect(cell?.dataset.inputPortName).toBe("config.max_words");
    expect(cell?.querySelector("input[type=number]")).not.toBeNull();
    expect(cell?.querySelector("[data-config-bound]")).toBeNull();

    const socket = container.querySelector<HTMLElement>(
      '[data-port-id="config.max_words"]',
    );
    expect(socket?.dataset.portConfigField).toBe("max_words");
    expect(socket?.dataset.portConnected).toBe("false");
    // The setting names itself; the socket adds no row or tab of its own.
    expect(
      container.querySelector('[data-port-tab="config.max_words"]'),
    ).toBeNull();
    expect(container.querySelectorAll("[data-port-row]")).toHaveLength(1);
  });

  it("swaps a wired setting's editor for its source, and disconnects back to typing", () => {
    const summarize = fixtureNode("summarize", summarizeSpec, {
      max_words: 50,
    });
    let document = documentOf(
      [notes, summarize],
      [configEdge("summarize", "max_words")],
    );
    const unbind = vi.fn((cardId: string, fieldId: string) => {
      const commands = graphCommandsFromConfigUnbind(document, cardId, fieldId);
      const removed = new Set(
        commands.flatMap((command) =>
          command.kind === "remove_edges" ? command.edge_ids : [],
        ),
      );
      document = {
        ...document,
        edges: document.edges.filter((edge) => !removed.has(edge.id)),
      };
    });
    const { container, render } = mount("summarize", document, unbind);

    const cell = fieldCell(container, "max_words");
    const bound = cell?.querySelector<HTMLElement>("[data-config-bound]");
    expect(bound?.dataset.configBound).toBe("edge");
    expect(bound?.textContent).toContain("Notes → Text");
    expect(cell?.querySelector("input")).toBeNull();

    const disconnect = cell?.querySelector<HTMLButtonElement>(
      '[data-config-unbind="max_words"]',
    );
    expect(disconnect?.getAttribute("aria-label")).toBe("Disconnect Max words");
    React.act(() => disconnect?.click());
    expect(unbind).toHaveBeenCalledWith("summarize", "max_words");

    render(document);
    const reopened = fieldCell(container, "max_words");
    expect(reopened?.querySelector("[data-config-bound]")).toBeNull();
    expect(
      reopened?.querySelector<HTMLInputElement>("input[type=number]")?.value,
    ).toBe("50");
  });

  it("draws a toggle's source on its one row, its name inside the pill", () => {
    const { container } = mount(
      "summarize",
      documentOf(
        [fixtureNode("summarize", summarizeSpec)],
        [],
        [configOrigin("summarize", "bullet_points")],
      ),
    );
    const cell = fieldCell(container, "bullet_points");
    expect(cell?.dataset.configRows).toBe("1");
    const bound = cell?.querySelector<HTMLElement>("[data-config-bound]");
    expect(bound?.dataset.configBound).toBe("origin");
    expect(bound?.textContent).toContain("Bullet points");
    expect(bound?.textContent).toContain("Library · Text value");
  });

  it("works the same on a service provider's prompt settings", () => {
    const provider = fixtureNode("provider", instructionsProviderSpec);
    const { container } = mount(
      "provider",
      documentOf(
        [notes, provider],
        [configEdge("provider", "system_instructions")],
      ),
    );
    expect(
      fieldCell(container, "system_instructions")?.querySelector(
        "[data-config-bound=edge]",
      ),
    ).not.toBeNull();
    expect(
      fieldCell(container, "user_instructions")?.querySelector("textarea"),
    ).not.toBeNull();
    expect(
      container.querySelector('[data-port-id="config.user_instructions"]'),
    ).not.toBeNull();
    // A read-only card shows the source with no way to drop it.
    expect(
      container.querySelector('[data-config-unbind="system_instructions"]'),
    ).toBeNull();
  });
});
