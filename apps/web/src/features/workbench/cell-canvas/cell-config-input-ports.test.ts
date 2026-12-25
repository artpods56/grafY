import { assert, describe, expect, it } from "vitest";

import type { NodeSpec } from "@/lib/api";

import {
  bindableInputPorts,
  boundConfigFieldsInDocument,
  configFieldOfPort,
  configPortSectionKey,
  findInputPort,
  isConfigFieldPromoted,
} from "../authoring/config-input-ports";
import {
  collectionModesForShapes,
  originCollectionModes,
} from "../authoring/types";
import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
} from "../authoring/graph-document";
import {
  bindableRegistry,
  configEdge,
  configOrigin,
  fixtureNode,
  instructionsProviderSpec,
  summarizeSpec,
  textSourceSpec,
} from "./cell-config-fixtures.test-support";
import { computeOperatorCardLayout } from "./cell-card-geometry";
import { FIRST_PORT_ROW, PORT_ROW_PITCH } from "./cell-model";
import {
  buildOperatorCardsAndSurfaces,
  graphCommandsFromConfigUnbind,
} from "./cell-operator-adapter";

function documentOf(
  nodes: AuthoredGraphDocument["nodes"],
  edges: AuthoredGraphDocument["edges"] = [],
  origins: AuthoredGraphDocument["origins"] = [],
): AuthoredGraphDocument {
  return { ...emptyCanvasDocument(), name: "Fixture", nodes, edges, origins };
}

type ConfigSections = Readonly<
  Record<string, Readonly<Record<string, boolean>>>
>;

function operator(
  document: AuthoredGraphDocument,
  id: string,
  configSections?: ConfigSections,
) {
  const { cards, surfaces } = buildOperatorCardsAndSurfaces(
    document,
    bindableRegistry,
    configSections ? { configSections } : undefined,
  );
  const surface = surfaces.get(id);
  const card = cards.find((candidate) => candidate.id === id);
  assert(surface?.kind === "operator" && card);
  return { surface, card };
}

/** The card view state a person leaves by promoting `field` on `nodeId`. */
function promoted(nodeId: string, field: string): ConfigSections {
  return { [nodeId]: { [configPortSectionKey(field)]: true } };
}

function withoutConfigPorts(spec: NodeSpec): NodeSpec {
  const { config_input_ports: _ports, ...rest } = spec;
  return rest;
}

const notes = fixtureNode("notes", textSourceSpec);
const summarize = fixtureNode("summarize", summarizeSpec, {
  instructions: "",
});
const provider = fixtureNode("provider", instructionsProviderSpec);

describe("config input ports: lookups", () => {
  it("resolves `config.<field>` beside the ordinary inputs", () => {
    expect(findInputPort(summarizeSpec, "text")?.name).toBe("text");
    expect(findInputPort(summarizeSpec, "config.max_words")?.config_field).toBe(
      "max_words",
    );
    expect(findInputPort(summarizeSpec, "config.unknown")).toBeUndefined();
    expect(bindableInputPorts(summarizeSpec).map(({ name }) => name)).toEqual([
      "text",
      "config.instructions",
      "config.max_words",
      "config.bullet_points",
    ]);
    expect(configFieldOfPort("config.max_words")).toBe("max_words");
    expect(configFieldOfPort("text")).toBeNull();
  });

  it("never maps a run through a setting", () => {
    const port = findInputPort(summarizeSpec, "config.instructions");
    assert(port);
    expect(collectionModesForShapes("many", port, "one")).toEqual([]);
    expect(collectionModesForShapes("one", port, "one")).toEqual(["direct"]);
    expect(originCollectionModes(port, "many")).toEqual([]);
    expect(originCollectionModes(port, "one")).toEqual(["direct"]);
  });

  it("counts enabled edges and origins as filling a setting", () => {
    const document = documentOf(
      [notes, summarize],
      [
        configEdge("summarize", "instructions"),
        configEdge("summarize", "max_words", false),
      ],
      [configOrigin("summarize", "bullet_points")],
    );
    expect([...boundConfigFieldsInDocument("summarize", document)]).toEqual([
      "instructions",
      "bullet_points",
    ]);
  });
});

describe("config input ports: an operator card", () => {
  it("keeps open settings as plain inline editors, with no sockets or extra rows", () => {
    const plain = operator(
      documentOf([
        fixtureNode("summarize", withoutConfigPorts(summarizeSpec), {
          instructions: "",
        }),
      ]),
      "summarize",
    );
    const { surface, card } = operator(documentOf([summarize]), "summarize");

    expect(card.heightCells).toBe(plain.card.heightCells);
    expect(card.ports).toEqual(plain.card.ports);
    expect(card.ports.some((port) => port.configField)).toBe(false);
    expect(
      surface.configFields?.map(({ id, span, denseRows }) => [
        id,
        span,
        denseRows,
      ]),
    ).toEqual(
      plain.surface.configFields?.map(({ id, span, denseRows }) => [
        id,
        span,
        denseRows,
      ]),
    );
    // Typed in, an empty required setting still says so.
    expect(
      surface.configFields?.find(({ id }) => id === "instructions")?.issue,
    ).toBe("Use at least 1 characters.");
    expect(
      surface.configFields?.find(({ id }) => id === "max_words")?.binding,
    ).toEqual({ portId: "config.max_words", artifactTypeId: "scalar.integer" });
  });

  it("moves a promoted setting into the input-port band, after the node's own inputs", () => {
    const { surface, card } = operator(
      documentOf([summarize]),
      "summarize",
      promoted("summarize", "max_words"),
    );
    expect(
      card.ports.map(({ id, direction, rowOffset }) => [
        id,
        direction,
        rowOffset,
      ]),
    ).toEqual([
      ["text", "input", FIRST_PORT_ROW],
      ["config.max_words", "input", FIRST_PORT_ROW + PORT_ROW_PITCH],
      ["summary", "output", FIRST_PORT_ROW],
    ]);
    const port = card.ports.find(({ id }) => id === "config.max_words");
    expect(port).toMatchObject({
      name: "Max words",
      artifactTypeId: "scalar.integer",
      shape: "one",
      required: false,
      configField: "max_words",
    });
    expect(port?.configSource).toBeUndefined();
    // Its editor leaves the config band, so it never shows twice.
    expect(surface.configFields?.map(({ id }) => id)).not.toContain(
      "max_words",
    );
    const layout = computeOperatorCardLayout(card, surface);
    expect(layout.portBand).toEqual({
      startRow: FIRST_PORT_ROW,
      heightCells: 1 + PORT_ROW_PITCH,
    });
  });

  it("treats a setting an edge fills as a port, naming the upstream step", () => {
    const { surface, card } = operator(
      documentOf([notes, summarize], [configEdge("summarize", "instructions")]),
      "summarize",
    );
    const port = card.ports.find(({ id }) => id === "config.instructions");
    expect(port?.configField).toBe("instructions");
    expect(port?.configSource).toMatchObject({
      kind: "edge",
      label: "Notes → Text",
    });
    expect(surface.configFields?.map(({ id }) => id)).not.toContain(
      "instructions",
    );
    // What arrives replaces the typed value, so the empty one is no issue.
    expect(surface.configFields?.some((field) => field.kind === "issues")).toBe(
      false,
    );
  });

  it("names a Library value by its type while an origin fills it", () => {
    const { card } = operator(
      documentOf([summarize], [], [configOrigin("summarize", "instructions")]),
      "summarize",
    );
    expect(
      card.ports.find(({ id }) => id === "config.instructions")?.configSource,
    ).toEqual({
      kind: "origin",
      label: "Library · Text value",
      title: "From the Library: scalar.text@1",
    });
  });

  it("marks a disabled edge's source as off, and keeps its port", () => {
    const { card } = operator(
      documentOf(
        [notes, summarize],
        [configEdge("summarize", "max_words", false)],
      ),
      "summarize",
    );
    expect(
      card.ports.find(({ id }) => id === "config.max_words")?.configSource
        ?.label,
    ).toBe("Notes → Text · off");
  });
});

describe("config input ports: a service provider card", () => {
  it("keeps prompt settings inline and only the service output as a port", () => {
    const { surface, card } = operator(documentOf([provider]), "provider");
    expect(card.ports.map(({ id, direction }) => [id, direction])).toEqual([
      ["engine", "output"],
    ]);
    expect(
      surface.configFields?.every((field) => field.binding !== undefined),
    ).toBe(true);
  });

  it("draws a wired and a promoted setting as port rows, the rest inline", () => {
    const open = operator(documentOf([provider]), "provider");
    const wired = operator(
      documentOf(
        [notes, provider],
        [configEdge("provider", "system_instructions")],
      ),
      "provider",
      promoted("provider", "user_instructions"),
    );
    expect(
      wired.card.ports.map(({ id, rowOffset, configSource }) => [
        id,
        rowOffset,
        configSource?.kind ?? null,
      ]),
    ).toEqual([
      ["config.system_instructions", FIRST_PORT_ROW, "edge"],
      ["config.user_instructions", FIRST_PORT_ROW + PORT_ROW_PITCH, null],
      ["engine", FIRST_PORT_ROW, null],
    ]);
    expect(wired.surface.configFields ?? []).toEqual([]);
    // Two textareas' rows give way to two port rows.
    expect(wired.card.heightCells).toBeLessThan(open.card.heightCells);
  });
});

describe("config input ports: promoting and returning inline", () => {
  it("keys a promotion under the card's config sections", () => {
    expect(configPortSectionKey("max_words")).toBe("port:max_words");
    expect(isConfigFieldPromoted({ "port:max_words": true }, "max_words")).toBe(
      true,
    );
    expect(
      isConfigFieldPromoted({ "port:max_words": false }, "max_words"),
    ).toBe(false);
    expect(isConfigFieldPromoted(undefined, "max_words")).toBe(false);
  });

  it("goes promote → connect → disconnect and demote → back inline with its typed value", () => {
    const typed = fixtureNode("summarize", summarizeSpec, { max_words: 50 });
    const inline = operator(documentOf([notes, typed]), "summarize");
    expect(inline.card.ports.some((port) => port.configField)).toBe(false);

    const sections = promoted("summarize", "max_words");
    const open = operator(documentOf([notes, typed]), "summarize", sections);
    expect(
      open.card.ports.find(({ id }) => id === "config.max_words")?.configSource,
    ).toBeUndefined();

    const document = documentOf(
      [notes, typed],
      [configEdge("summarize", "max_words")],
    );
    const wired = operator(document, "summarize", sections);
    expect(
      wired.card.ports.find(({ id }) => id === "config.max_words")?.configSource
        ?.kind,
    ).toBe("edge");

    // Returning inline drops the edge and the promotion together.
    expect(
      graphCommandsFromConfigUnbind(document, "summarize", "max_words"),
    ).toEqual([
      { kind: "remove_edges", edge_ids: ["notes-to-summarize-max_words"] },
    ]);
    const back = operator(documentOf([notes, typed]), "summarize", {
      summarize: { [configPortSectionKey("max_words")]: false },
    });
    expect(back.card.ports).toEqual(inline.card.ports);
    expect(
      back.surface.configFields?.find(({ id }) => id === "max_words")?.rawValue,
    ).toBe(50);
  });
});

describe("config input ports: disconnecting", () => {
  it("drops every edge and origin that fills the setting, and nothing else", () => {
    const document = documentOf(
      [notes, summarize],
      [
        configEdge("summarize", "instructions"),
        configEdge("summarize", "max_words"),
      ],
      [configOrigin("summarize", "instructions")],
    );
    expect(
      graphCommandsFromConfigUnbind(document, "summarize", "instructions"),
    ).toEqual([
      { kind: "remove_edges", edge_ids: ["notes-to-summarize-instructions"] },
      {
        kind: "remove_origins",
        origin_ids: ["library-to-summarize-instructions"],
      },
    ]);
    expect(
      graphCommandsFromConfigUnbind(document, "summarize", "bullet_points"),
    ).toEqual([]);
  });
});
