// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "../../authoring/graph-document";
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
  return { ...emptyCanvasDocument(), name: "Fixture", nodes, edges, origins };
}

type ConfigSections = Record<string, Record<string, boolean>>;

interface Handlers {
  onPromoteConfigField?: (cardId: string, fieldId: string) => void;
  onUnbindConfigField?: (cardId: string, fieldId: string) => void;
}

/**
 * Mounts the card a node draws, and redraws it from whatever document and
 * card view state the test hands `render` next, the way the canvas does after
 * a command.
 */
function mount(
  nodeId: string,
  document: AuthoredGraphDocument,
  handlers: Handlers = {},
  sections: ConfigSections = {},
) {
  const container = window.document.createElement("div");
  window.document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  const render = (
    next: AuthoredGraphDocument,
    nextSections: ConfigSections = sections,
  ) => {
    const { cards, surfaces } = buildOperatorCardsAndSurfaces(
      next,
      bindableRegistry,
      { configSections: nextSections },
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
          {...handlers}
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

function configBand(container: Element) {
  return container.querySelector<HTMLElement>("[data-config-band]");
}

function portRowOf(container: Element, portId: string) {
  return container
    .querySelector(`[data-config-port-row="${portId}"]`)
    ?.closest<HTMLElement>("[data-port-row]");
}

describe("CellOperatorCard: settings an edge or an origin may fill", () => {
  it("keeps an open setting a plain inline editor with no socket in the config band", () => {
    const { container } = mount(
      "summarize",
      documentOf([fixtureNode("summarize", summarizeSpec)]),
      { onPromoteConfigField: () => {} },
    );
    const cell = fieldCell(container, "max_words");
    // Still a Library drop target, so a value dropped on it attaches there.
    expect(cell?.dataset.inputNodeId).toBe("summarize");
    expect(cell?.dataset.inputPortName).toBe("config.max_words");
    expect(cell?.querySelector("input[type=number]")).not.toBeNull();
    expect(configBand(container)?.querySelector("[data-port-id]")).toBeNull();
    expect(container.querySelector('[data-port-id^="config."]')).toBeNull();
    // Only the node's own text / summary row.
    expect(container.querySelectorAll("[data-port-row]")).toHaveLength(1);
    // Every bindable setting offers to become a port, on its label row.
    for (const field of ["instructions", "max_words", "bullet_points"]) {
      expect(
        fieldCell(container, field)?.querySelector(
          `[data-config-promote="${field}"]`,
        ),
      ).not.toBeNull();
    }
  });

  it("goes promote → port band → connect → disconnect → back inline", () => {
    const summarize = fixtureNode("summarize", summarizeSpec, {
      max_words: 50,
    });
    let sections: ConfigSections = {};
    let document = documentOf([notes, summarize]);
    const setPromoted = (fieldId: string, on: boolean) => {
      sections = {
        ...sections,
        summarize: { ...sections.summarize, [`port:${fieldId}`]: on },
      };
    };
    const promote = vi.fn((_cardId: string, fieldId: string) =>
      setPromoted(fieldId, true),
    );
    const unbind = vi.fn((cardId: string, fieldId: string) => {
      setPromoted(fieldId, false);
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
    const { container, render } = mount("summarize", document, {
      onPromoteConfigField: promote,
      onUnbindConfigField: unbind,
    });

    const promoteButton = container.querySelector<HTMLButtonElement>(
      '[data-config-promote="max_words"]',
    );
    expect(promoteButton?.getAttribute("aria-label")).toBe(
      "Use Max words as an input port",
    );
    React.act(() => promoteButton?.click());
    expect(promote).toHaveBeenCalledWith("summarize", "max_words");
    render(document, sections);

    // A standard input row in the port band; its editor left the config band.
    const row = portRowOf(container, "config.max_words");
    expect(row).not.toBeNull();
    expect(
      row?.querySelector('[data-port-tab="config.max_words"]')?.textContent,
    ).toContain("Max words");
    const socket = container.querySelector<HTMLElement>(
      '[data-port-id="config.max_words"]',
    );
    expect(socket?.dataset.portConnected).toBe("false");
    expect(configBand(container)?.contains(socket ?? null)).toBe(false);
    expect(fieldCell(container, "max_words")).toBeNull();
    expect(row?.querySelector("[data-config-port-source]")).toBeNull();
    expect(
      row
        ?.querySelector('[data-config-port-return="max_words"]')
        ?.getAttribute("aria-label"),
    ).toBe("Type Max words on the card again");

    // A wire lands on it like on any input.
    document = {
      ...document,
      edges: [configEdge("summarize", "max_words")],
    };
    render(document, sections);
    const wiredRow = portRowOf(container, "config.max_words");
    expect(
      wiredRow?.querySelector<HTMLElement>("[data-config-port-source]")
        ?.textContent,
    ).toBe("Notes → Text");
    const disconnect = wiredRow?.querySelector<HTMLButtonElement>(
      '[data-config-port-return="max_words"]',
    );
    expect(disconnect?.getAttribute("aria-label")).toBe(
      "Disconnect Max words and type it again",
    );
    React.act(() => disconnect?.click());
    expect(unbind).toHaveBeenCalledWith("summarize", "max_words");
    expect(document.edges).toEqual([]);

    render(document, sections);
    expect(portRowOf(container, "config.max_words")).toBeFalsy();
    expect(
      fieldCell(container, "max_words")?.querySelector<HTMLInputElement>(
        "input[type=number]",
      )?.value,
    ).toBe("50");
  });

  it("moves a setting a Library value fills into the port band by itself", () => {
    const { container } = mount(
      "summarize",
      documentOf(
        [fixtureNode("summarize", summarizeSpec)],
        [],
        [configOrigin("summarize", "bullet_points")],
      ),
    );
    expect(fieldCell(container, "bullet_points")).toBeNull();
    const source = portRowOf(
      container,
      "config.bullet_points",
    )?.querySelector<HTMLElement>("[data-config-port-source]");
    expect(source?.dataset.configPortSource).toBe("origin");
    expect(source?.textContent).toBe("Library · Text value");
  });

  it("works the same on a service provider's prompt settings", () => {
    const provider = fixtureNode("provider", instructionsProviderSpec);
    const { container } = mount(
      "provider",
      documentOf(
        [notes, provider],
        [configEdge("provider", "system_instructions")],
      ),
      { onPromoteConfigField: () => {} },
    );
    expect(
      portRowOf(container, "config.system_instructions")?.querySelector(
        "[data-config-port-source=edge]",
      ),
    ).not.toBeNull();
    expect(fieldCell(container, "system_instructions")).toBeNull();
    const user = fieldCell(container, "user_instructions");
    expect(user?.querySelector("textarea")).not.toBeNull();
    // The promote control shares the textarea's label row with its expand one.
    const promote = user?.querySelector(
      '[data-config-promote="user_instructions"]',
    );
    expect(promote).not.toBeNull();
    expect(
      promote?.parentElement?.querySelector('[aria-label^="Expand"]'),
    ).not.toBeNull();
    // A read-only card shows the source with no way to drop it.
    expect(
      container.querySelector(
        '[data-config-port-return="system_instructions"]',
      ),
    ).toBeNull();
  });
});
