import { describe, expect, it } from "vitest";

import type { ArtifactRef, Port, CanvasOrigin } from "@/lib/api";

import { artifactPortFixture } from "../../test-fixtures";
import { planUseInStep, type UseInStepPlanInput } from "./use-in-step-commands";

function ref(id: string): ArtifactRef {
  return { artifact_id: id, artifact_type: "image", schema_version: 1 };
}

function refs(count: number): ArtifactRef[] {
  return Array.from({ length: count }, (_, index) =>
    ref(`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`),
  );
}

const PORT: Port = artifactPortFixture({
  name: "document",
  title: null,
  direction: "input",
  artifact_type: { id: "image", schema_version: 1 },
  also_accepts: [],
});

function input(
  overrides: Partial<UseInStepPlanInput> = {},
): UseInStepPlanInput {
  return {
    refs: refs(3),
    how: "replace",
    nodeId: "read",
    port: PORT,
    targetSpec: { outputs: [{ ...PORT, direction: "output" }] },
    bindings: {},
    addNode: null,
    sourceCardId: null,
    cards: [],
    origins: [],
    edges: [],
    conversions: [],
    newCardId: "card-new",
    ...overrides,
  };
}

describe("planUseInStep", () => {
  it("adds one list card and a mapped origin that names it", () => {
    const plan = planUseInStep(input());
    expect(plan?.card.kind).toBe("add");
    expect(plan?.card.id).toBe("card-new");
    const [command] = plan?.commands ?? [];
    expect(command?.kind).toBe("add_origin");
    if (command?.kind !== "add_origin") return;
    expect(command.origin.collection_mode).toBe("map");
    expect(command.origin.source_card_ids).toEqual([
      "card-new",
      "card-new",
      "card-new",
    ]);
  });

  it("replaces in place: the card that feeds the input takes the refs", () => {
    const origin: CanvasOrigin = {
      role: "constant",
      id: "o",
      to_node: "read",
      to_port: "document",
      to_plug: null,
      value: {
        artifact_type: "image",
        schema_version: 1,
        item_refs: [ref("old")],
        ordered: true,
        index_key: "order_index",
        sequence_id: "s",
      },
      collection_mode: "map",
      conversion_path: [],
      source_card_ids: ["card-old"],
    };
    const plan = planUseInStep(
      input({
        origins: [origin],
        cards: [{ id: "card-old", value: origin.value }],
      }),
    );
    expect(plan?.card).toMatchObject({ kind: "update", id: "card-old" });
    expect(plan?.commands.map((command) => command.kind)).toEqual([
      "update_origin",
    ]);
  });

  it("measures the batch for 200 and 500 files", () => {
    // §9.4 / R8: the origin carries every ref; the room's frame cap is the
    // server's WebSocket message size (16 MiB by default).
    for (const count of [200, 500]) {
      const plan = planUseInStep(input({ refs: refs(count) }));
      const bytes = JSON.stringify(plan?.commands).length;
      expect(bytes).toBeLessThan(count * 250);
    }
  });
});
