import { assert, describe, expect, it } from "vitest";

import type { NodeSpec } from "@/lib/api";

import {
  bindableInputPorts,
  boundConfigFieldsInDocument,
  configFieldOfPort,
  findInputPort,
} from "../authoring/config-input-ports";
import {
  collectionModesForShapes,
  originCollectionModes,
} from "../authoring/types";
import type { AuthoredGraphDocument } from "../authoring/graph-document";
import {
  bindableRegistry,
  configEdge,
  configOrigin,
  fixtureNode,
  instructionsProviderSpec,
  summarizeSpec,
  textSourceSpec,
} from "./cell-config-fixtures.test-support";
import {
  computeOperatorCardLayout,
  configShelfPlacements,
  configSocketRows,
} from "./cell-card-geometry";
import {
  buildOperatorCardsAndSurfaces,
  graphCommandsFromConfigUnbind,
} from "./cell-operator-adapter";

function documentOf(
  nodes: AuthoredGraphDocument["nodes"],
  edges: AuthoredGraphDocument["edges"] = [],
  origins: AuthoredGraphDocument["origins"] = [],
): AuthoredGraphDocument {
  return { name: "Fixture", nodes, edges, origins, agents: [] };
}

function operator(document: AuthoredGraphDocument, id: string) {
  const { cards, surfaces } = buildOperatorCardsAndSurfaces(
    document,
    bindableRegistry,
  );
  const surface = surfaces.get(id);
  const card = cards.find((candidate) => candidate.id === id);
  assert(surface?.kind === "operator" && card);
  return { surface, card };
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
  it("keeps open settings in place, each with a quiet socket and no extra rows", () => {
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
    expect(surface.configFields?.map(({ id, span }) => [id, span])).toEqual(
      plain.surface.configFields?.map(({ id, span }) => [id, span]),
    );
    const sockets = card.ports.filter((port) => port.configField);
    expect(sockets.map(({ id }) => id)).toEqual([
      "config.instructions",
      "config.max_words",
      "config.bullet_points",
    ]);
    expect(
      sockets.every(
        (port) => port.direction === "input" && port.shape === "one",
      ),
    ).toBe(true);
    // Typed in, an empty required setting still says so.
    expect(
      surface.configFields?.find(({ id }) => id === "instructions")?.issue,
    ).toBe("Use at least 1 characters.");
    expect(
      surface.configFields?.find(({ id }) => id === "max_words")?.binding,
    ).toEqual({ portId: "config.max_words", artifactTypeId: "scalar.integer" });
  });

  it("puts each socket on its own setting's row, inside the config band", () => {
    const { surface, card } = operator(documentOf([summarize]), "summarize");
    const layout = computeOperatorCardLayout(card, surface);
    assert(layout.configBand);
    // The sockets sit in the config band, never stretch the port band.
    expect(layout.portBand).toEqual({ startRow: 1, heightCells: 1 });

    const fields = surface.configFields ?? [];
    const { placements } = configShelfPlacements(fields);
    const rows = configSocketRows(fields);
    const socketRows = card.ports
      .filter((port) => port.configField)
      .map((port) => port.rowOffset);
    expect(new Set(socketRows).size).toBe(socketRows.length);
    fields.forEach((field, index) => {
      const socket = card.ports.find(
        (port) => port.id === field.binding?.portId,
      );
      const row = rows.get(index);
      if (!socket || row === undefined) return;
      const placement = placements[index];
      assert(placement);
      expect(socket.rowOffset).toBe(layout.configBand!.startRow + row);
      expect(row).toBeGreaterThanOrEqual(placement.row);
      expect(row).toBeLessThan(placement.row + placement.rows);
    });
  });

  it("shows the upstream step in place of the editor while an edge fills it", () => {
    const { surface, card } = operator(
      documentOf([notes, summarize], [configEdge("summarize", "instructions")]),
      "summarize",
    );
    const instructions = surface.configFields?.find(
      ({ id }) => id === "instructions",
    );
    expect(instructions).toMatchObject({
      span: 2,
      denseRows: 2,
      binding: {
        portId: "config.instructions",
        source: { kind: "edge", label: "Notes → Text" },
      },
    });
    // What arrives replaces the typed value, so the empty one is no issue.
    expect(instructions?.issue).toBeUndefined();
    expect(surface.configFields?.some((field) => field.kind === "issues")).toBe(
      false,
    );
    const socket = card.ports.find(({ id }) => id === "config.instructions");
    const layout = computeOperatorCardLayout(card, surface);
    expect(socket?.rowOffset).toBe(layout.configBand?.startRow);
  });

  it("names a Library value by its type while an origin fills it", () => {
    const { surface } = operator(
      documentOf([summarize], [], [configOrigin("summarize", "instructions")]),
      "summarize",
    );
    expect(
      surface.configFields?.find(({ id }) => id === "instructions")?.binding
        ?.source,
    ).toEqual({
      kind: "origin",
      label: "Library · Text value",
      title: "From the Library: scalar.text@1",
    });
  });

  it("marks a disabled edge's source as off, and keeps its row", () => {
    const { surface } = operator(
      documentOf(
        [notes, summarize],
        [configEdge("summarize", "max_words", false)],
      ),
      "summarize",
    );
    expect(
      surface.configFields?.find(({ id }) => id === "max_words")?.binding
        ?.source?.label,
    ).toBe("Notes → Text · off");
  });
});

describe("config input ports: a service provider card", () => {
  it("draws an open socket on each prompt setting beside its service output", () => {
    const { surface, card } = operator(documentOf([provider]), "provider");
    expect(card.ports.map(({ id, direction }) => [id, direction])).toEqual([
      ["engine", "output"],
      ["config.system_instructions", "input"],
      ["config.user_instructions", "input"],
    ]);
    expect(
      surface.configFields?.every(
        (field) => field.binding && !field.binding.source,
      ),
    ).toBe(true);
  });

  it("swaps a wired setting for its source and keeps the other one editable", () => {
    const open = operator(documentOf([provider]), "provider");
    const wired = operator(
      documentOf(
        [notes, provider],
        [configEdge("provider", "system_instructions")],
        [configOrigin("provider", "user_instructions")],
      ),
      "provider",
    );
    const [system, user] = wired.surface.configFields ?? [];
    expect(system?.binding?.source?.kind).toBe("edge");
    expect(user?.binding?.source?.kind).toBe("origin");
    // A textarea's four rows give way to its label and the source.
    expect(system?.denseRows).toBe(2);
    expect(wired.card.heightCells).toBeLessThan(open.card.heightCells);
    const sockets = wired.card.ports.filter((port) => port.configField);
    expect(sockets.map(({ rowOffset }) => rowOffset)).toEqual([
      computeOperatorCardLayout(wired.card, wired.surface).configBand!.startRow,
      computeOperatorCardLayout(wired.card, wired.surface).configBand!
        .startRow + 2,
    ]);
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
