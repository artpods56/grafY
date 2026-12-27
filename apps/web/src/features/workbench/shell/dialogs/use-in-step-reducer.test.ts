import { describe, expect, it } from "vitest";

import type { ArtifactRef, NodeSpec, Port, CanvasOrigin } from "@/lib/api";

import { artifactPortFixture } from "../../test-fixtures";
import {
  MAX_LIST_REFS,
  initialUseInStepState,
  inStepReducer,
  inStepView,
  type UseInStepContext,
} from "./use-in-step-reducer";

function ref(id: string, type = "image"): ArtifactRef {
  return { artifact_id: id, artifact_type: type, schema_version: 1 };
}

function port(overrides: Partial<Port> = {}): Port {
  return artifactPortFixture({
    name: "document",
    title: "Scan or PDF",
    direction: "input",
    artifact_type: { id: "image", schema_version: 1 },
    also_accepts: [],
    ...overrides,
  });
}

function refs(count: number): ArtifactRef[] {
  return Array.from({ length: count }, (_, index) => ref(`a${index}`));
}

function context(overrides: Partial<UseInStepContext> = {}): UseInStepContext {
  return {
    refs: refs(200),
    steps: [
      {
        id: "read",
        title: "Read document",
        inputs: [port()],
        outputs: [port({ direction: "output" })],
        bindings: {},
      },
    ],
    catalog: [],
    origins: [],
    feeds: [],
    conversions: [],
    ...overrides,
  };
}

describe("use in a step", () => {
  it("preselects the only compatible input and maps a one-item port", () => {
    const ctx = context();
    const view = inStepView(ctx, initialUseInStepState(ctx));
    expect(view.target?.nodeId).toBe("read");
    expect(view.target?.mode).toBe("map");
    expect(view.canUse).toBe(true);
    expect(view.canAppend).toBe(false);
  });

  it("passes a list whole to a port that takes lists", () => {
    const ctx = context({
      steps: [
        {
          id: "read",
          title: "Read document",
          outputs: [],
          inputs: [port({ shape: "many", accepted_shapes: ["many"] })],
          bindings: {},
        },
      ],
    });
    expect(inStepView(ctx, initialUseInStepState(ctx)).target?.mode).toBe(
      "direct",
    );
  });

  it("offers Add to it and skips files already in the list", () => {
    const held: CanvasOrigin = {
      role: "constant",
      id: "o",
      to_node: "read",
      to_port: "document",
      to_plug: null,
      value: {
        artifact_type: "image",
        schema_version: 1,
        item_refs: [ref("a0"), ref("x")],
        ordered: true,
        index_key: "order_index",
        sequence_id: "s",
      },
      collection_mode: "map",
      conversion_path: [],
    };
    const ctx = context({ refs: [ref("a0"), ref("a1")], origins: [held] });
    const state = inStepReducer(initialUseInStepState(ctx), {
      type: "how",
      how: "append",
    });
    const view = inStepView(ctx, state);
    expect(view.canAppend).toBe(true);
    expect(view.skipped).toBe(1);
    expect(view.refs.map((r) => r.artifact_id)).toEqual(["a0", "x", "a1"]);
  });

  it("refuses more than 500 files", () => {
    const ctx = context({ refs: refs(MAX_LIST_REFS + 1) });
    const view = inStepView(ctx, initialUseInStepState(ctx));
    expect(view.tooMany).toBe(true);
    expect(view.canUse).toBe(false);
  });

  it("refuses files of different kinds", () => {
    const ctx = context({ refs: [ref("a"), ref("b", "pdf")] });
    expect(inStepView(ctx, initialUseInStepState(ctx)).problem).toBe("mixed");
  });

  it("offers a new step from the catalog when no input takes them", () => {
    const spec = {
      operator_id: "ocr.read",
      operator_version: "1",
      title: "Read document",
      inputs: [port()],
      outputs: [port({ direction: "output" })],
    } as unknown as NodeSpec;
    const ctx = context({ steps: [], catalog: [spec] });
    const view = inStepView(ctx, initialUseInStepState(ctx));
    expect(view.target?.kind).toBe("new");
    expect(view.target?.mode).toBe("map");
  });
});
