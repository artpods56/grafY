import { describe, expect, it } from "vitest";

import type {
  GraphDefinition,
  SavedGraphDocument,
  SavedGraphNode,
  SavedGraphOrigin,
} from "@/lib/api";

import { emptyGraphPresentation } from "../artifacts/card-presentation";
import { graphFromSection } from "./graph-from-section";

type Presentation = NonNullable<SavedGraphDocument["presentation"]>;

function node(id: string): SavedGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: "text.upper",
    operator_version: 1,
    position: { x: 0, y: 0 },
    config: { label: id },
    input_plugs: [],
    artifact_type_bindings: [],
  };
}

function edge(from: string, to: string): SavedGraphDocument["edges"][number] {
  return {
    id: `${from}-${to}`,
    from_node: from,
    from_port: "text",
    to_node: to,
    to_port: "text",
    collection_mode: "direct",
    conversion_path: [],
    enabled: true,
  };
}

function origin(toNode: string, sourceCardIds: string[]): SavedGraphOrigin {
  return {
    id: `origin-${toNode}`,
    to_node: toNode,
    to_port: "extra",
    collection_mode: "direct",
    conversion_path: [],
    source_card_ids: sourceCardIds,
    value: {
      artifact_id: "00000000-0000-4000-8000-000000000001",
      artifact_type: "scalar.text",
      schema_version: 1,
    },
  };
}

function card(id: string): Presentation["cards"][number] {
  return { id, position: { x: 0, y: 0 } };
}

function link(source: string, target: string): Presentation["links"][number] {
  return {
    id: `card-link-${source}-${target}`,
    source_node_id: source,
    source_port_name: "text",
    target_card_id: target,
  };
}

function section(
  memberIds: string[],
  title = "Clean names",
): Presentation["annotations"][number] {
  return {
    id: "frame",
    kind: "section",
    position: { x: 0, y: 0 },
    layout: { width: 400, height: 300 },
    text: "",
    title,
    color: "slate",
    member_ids: memberIds,
  };
}

function graph(
  name: string,
  document: Partial<SavedGraphDocument> = {},
): GraphDefinition {
  return {
    id: name,
    name,
    document: {
      schema_version: 7,
      nodes: [],
      edges: [],
      origins: [],
      agents: [],
      presentation: emptyGraphPresentation(),
      ...document,
    },
  };
}

describe("graphFromSection", () => {
  it("copies the members and leaves the wires that cross the frame", () => {
    const main = graph("Main", {
      nodes: [node("read"), node("trim"), node("upper"), node("save")],
      edges: [
        edge("read", "trim"),
        edge("trim", "upper"),
        edge("upper", "save"),
      ],
      presentation: {
        ...emptyGraphPresentation(),
        annotations: [section(["trim", "upper"])],
      },
    });

    const copy = graphFromSection([main], "Main", "frame");

    expect(copy?.name).toBe("Clean names");
    expect(copy?.document.nodes).toEqual([node("trim"), node("upper")]);
    expect(copy?.document.edges).toEqual([edge("trim", "upper")]);
    expect(copy?.document.presentation).toEqual(emptyGraphPresentation());
  });

  it("keeps member cards, their links and origins, and drops the rest", () => {
    const main = graph("Main", {
      nodes: [node("outside"), node("trim")],
      origins: [
        origin("trim", ["card-kept", "card-left"]),
        origin("outside", ["card-kept"]),
      ],
      presentation: {
        ...emptyGraphPresentation(),
        cards: [
          card("card-kept"),
          card("card-made"),
          card("card-fed"),
          card("card-left"),
        ],
        links: [
          link("trim", "card-made"),
          link("outside", "card-fed"),
          link("trim", "card-left"),
        ],
        bindings: [
          {
            id: "card-binding-kept",
            source_card_id: "card-made",
            target_card_id: "card-kept",
            mappings: [],
            effects: ["highlight"],
            empty_selection: "show_all",
          },
          {
            id: "card-binding-left",
            source_card_id: "card-made",
            target_card_id: "card-left",
            mappings: [],
            effects: ["highlight"],
            empty_selection: "show_all",
          },
        ],
        annotations: [section(["trim", "card-kept", "card-made", "card-fed"])],
      },
    });

    const copy = graphFromSection([main], "Main", "frame");

    expect(copy?.document.origins).toEqual([
      { ...origin("trim", []), source_card_ids: ["card-kept", null] },
    ]);
    expect(copy?.document.presentation?.cards).toEqual([
      card("card-kept"),
      card("card-made"),
    ]);
    expect(copy?.document.presentation?.links).toEqual([
      link("trim", "card-made"),
    ]);
    expect(copy?.document.presentation?.bindings.map(({ id }) => id)).toEqual([
      "card-binding-kept",
    ]);
  });

  function slotEdge(
    from: string,
    to: string,
    slot: string,
  ): SavedGraphDocument["edges"][number] {
    return { ...edge(from, to), to_port: "items", to_plug: slot };
  }

  function listNode(id: string, slots: string[]): SavedGraphNode {
    return {
      ...node(id),
      input_plugs: slots.map((slot) => ({ id: slot, port: "items" })),
    };
  }

  function framed(
    nodes: SavedGraphNode[],
    edges: SavedGraphDocument["edges"],
    members: string[],
  ) {
    return graph("Main", {
      nodes,
      edges,
      presentation: {
        ...emptyGraphPresentation(),
        annotations: [section(members)],
      },
    });
  }

  it("drops the slot a cut connection fed and says the list is partly fed", () => {
    const main = framed(
      [node("outside"), node("inside"), listNode("join", ["a", "b"])],
      [slotEdge("outside", "join", "a"), slotEdge("inside", "join", "b")],
      ["inside", "join"],
    );

    const copy = graphFromSection([main], "Main", "frame");

    expect(copy?.document.nodes[1]?.input_plugs).toEqual([
      { id: "b", port: "items" },
    ]);
    expect(copy?.warnings).toEqual([
      "Not an input, because steps inside the graph still feed part of the list: “items”.",
    ]);
  });

  it("drops every slot of a list fed only from outside, without a warning", () => {
    const main = framed(
      [node("outside"), listNode("join", ["a"])],
      [slotEdge("outside", "join", "a")],
      ["join"],
    );

    const copy = graphFromSection([main], "Main", "frame");

    expect(copy?.document.nodes[0]?.input_plugs).toEqual([]);
    expect(copy?.warnings).toEqual([]);
  });

  it("says a setting fed from outside is no input", () => {
    const main = framed(
      [node("outside"), node("trim")],
      [{ ...edge("outside", "trim"), to_port: "config.label" }],
      ["trim"],
    );

    const copy = graphFromSection([main], "Main", "frame");

    expect(copy?.warnings).toEqual([
      "Settings cannot be inputs, so the new graph uses their typed values: “label”.",
    ]);
  });

  it("numbers the name when a Graph already holds it", () => {
    const main = graph("Main", {
      nodes: [node("trim")],
      presentation: {
        ...emptyGraphPresentation(),
        annotations: [section(["trim"])],
      },
    });

    const copy = graphFromSection(
      [main, graph("clean names")],
      "Main",
      "frame",
    );

    expect(copy?.name).toBe("Clean names 2");
  });

  it("makes nothing of a frame with no step in it", () => {
    const main = graph("Main", {
      nodes: [node("trim")],
      presentation: {
        ...emptyGraphPresentation(),
        cards: [card("card-note")],
        annotations: [section(["card-note"])],
      },
    });

    const copy = graphFromSection([main], "Main", "frame");

    expect(copy).toBeNull();
  });
});
