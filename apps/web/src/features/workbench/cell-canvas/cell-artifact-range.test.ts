import { assert, describe, expect, it } from "vitest";

import type { NodeRegistry, NodeSpec } from "@/lib/api";

import { configPortName } from "../authoring/config-input-ports";
import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphOrigin,
} from "../authoring/graph-document";
import { nodeSpecFixture } from "../test-fixtures";
import { buildArtifactCardsAndSurfaces } from "./cell-artifact-adapter";

describe("numeric ranges for artifact cards", () => {
  function rangeFor(
    properties: NodeSpec["config_schema"],
    artifact_type = "scalar.number",
  ) {
    const artifact = {
      artifact_id: "number",
      artifact_type,
      schema_version: 1,
    };
    const spec = nodeSpecFixture({
      operator_id: "test.range",
      config_schema: { properties },
    });
    const registry: NodeRegistry = {
      nodes: [spec],
      artifact_types: [
        {
          key: { id: artifact_type, schema_version: 1 },
          title: "Number",
          authorable: true,
          preview_kind: "text",
          bundle: { format: "inline-json", version: 1 },
          export_formats: [],
          field_projections: [],
          payload_schema: {},
        },
      ],
      artifact_conversions: [],
      areas: [],
      tasks: [],
      packs: [],
      plugins: [],
    };
    const origin = (
      port: string,
      owners?: AuthoredGraphOrigin["source_card_ids"],
    ): AuthoredGraphOrigin => ({
      id: port,
      to_node: "target",
      to_port: port,
      value: artifact,
      role: "constant",
      collection_mode: "direct",
      conversion_path: [],
      source_card_ids: owners,
    });
    const document: AuthoredGraphDocument = {
      ...emptyCanvasDocument(),
      name: "Ranges",
      cards: [
        {
          id: "card",
          position: { x: 0, y: 0 },
          source: { kind: "artifact", artifact_ref: artifact },
        },
      ],
      origins: [
        origin(configPortName("unrelated"), ["other"]),
        origin("first", ["card"]),
        origin(configPortName("partial"), ["card"]),
        origin(configPortName("first"), [null, "card"]),
        origin(configPortName("second")), // Legacy value-only origin.
      ],
    };
    const { surfaces } = buildArtifactCardsAndSurfaces(
      document,
      registry,
      new Map([["target", spec]]),
      {},
    );
    const surface = surfaces.get("card");
    assert(surface?.kind === "artifact");
    return surface.numericRange;
  }

  it("intersects owned config origins, honoring titles, exclusive bounds and multipleOf", () => {
    expect(
      rangeFor({
        unrelated: { minimum: 20, maximum: 30 },
        partial: { maximum: 0.3 },
        first: {
          title: "Opacity",
          exclusiveMinimum: 0,
          maximum: 1,
          multipleOf: 0.1,
        },
        second: { minimum: 0.2, exclusiveMaximum: 0.9, multipleOf: 0.2 },
      }),
    ).toEqual({
      min: 0.2,
      max: 0.7,
      step: 0.2,
      label: "Opacity",
      source: "config-port",
    });
  });

  it("uses whole-number steps and leaves disjoint or unbounded ports without a slider", () => {
    expect(
      rangeFor(
        {
          first: { exclusiveMinimum: 0, exclusiveMaximum: 10 },
        },
        "scalar.integer",
      ),
    ).toEqual({
      min: 1,
      max: 9,
      step: 1,
      label: "first",
      source: "config-port",
    });
    expect(rangeFor({ first: { minimum: 0 } })).toBeUndefined();
    expect(
      rangeFor({
        first: { minimum: 0, maximum: 1 },
        second: { minimum: 1, maximum: 2 },
      }),
    ).toBeUndefined();
  });

  it("chooses a readable fractional step from the span", () => {
    expect(rangeFor({ first: { minimum: 4, maximum: 9 } })).toEqual({
      min: 4,
      max: 9,
      step: 0.05,
      label: "first",
      source: "config-port",
    });
  });
});
