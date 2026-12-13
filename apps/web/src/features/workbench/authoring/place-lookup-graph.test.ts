import { describe, expect, it } from "vitest";

import type { GraphDefinition } from "@/lib/api";

import { nodeSpecFixture } from "../test-fixtures";
import {
  buildGeoNamesToolGraphDocument,
  DEPLOYMENT_DEFAULT_ACCOUNT,
  geoNamesDeploymentDefaults,
  nextPlaceLookupGraphName,
  PLACE_LOOKUP_NODE_IDS,
  resolveGeoNamesCredentials,
} from "./place-lookup-graph";
import { graphInterface } from "./project-graphs";

const spec = nodeSpecFixture({
  operator_id: "gis.geonames.lookup",
  config_schema: {
    type: "object",
    properties: {
      radius_km: { type: "number", default: 10 },
      fuzzy: { type: "number", default: 1 },
      max_rows: { type: "integer", default: 10 },
    },
  },
  secret_inputs: [
    {
      name: "username",
      title: "GeoNames username",
      config_dependencies: [],
      provider_kind: "geonames",
      supports_verification: true,
    },
  ],
});

function definition(
  document = buildGeoNamesToolGraphDocument({ spec }),
): GraphDefinition {
  return { id: "tool", name: "GeoNames lookup", document };
}

function credential(
  id: string,
  provider_kind = "geonames",
  usable = true,
): { id: string; label: string; provider_kind: string; usable: boolean } {
  return { id, label: `Account ${id}`, provider_kind, usable };
}

describe("buildGeoNamesToolGraphDocument", () => {
  it("publishes a required name, an optional near and a candidates output", () => {
    expect(graphInterface(definition())).toEqual({
      inputs: [
        {
          name: "name",
          artifactType: { id: "scalar.text", schema_version: 1 },
          required: true,
          description: null,
        },
        {
          name: "near",
          artifactType: { id: "geo.point", schema_version: 1 },
          required: false,
          description: null,
        },
      ],
      outputs: [
        {
          name: "candidates",
          artifactType: { id: "geo.place_candidates", schema_version: 1 },
          required: true,
          description: null,
        },
      ],
    });
  });

  it("keeps boundary config to the keys the server accepts", () => {
    const document = buildGeoNamesToolGraphDocument({ spec });
    expect(document.schema_version).toBe(7);
    for (const node of document.nodes) {
      if (!node.operator_id.startsWith("graph.")) continue;
      expect(node.kind).toBe("builtin");
      expect(node.operator_version).toBe(1);
      for (const key of Object.keys(node.config ?? {}))
        expect(["public_name", "required", "description"]).toContain(key);
    }
    const output = document.nodes.find(
      (node) => node.id === PLACE_LOOKUP_NODE_IDS.candidates,
    );
    expect(output?.config).toEqual({ public_name: "candidates" });
  });

  it("configures the lookup from the spec's defaults and the chosen radius", () => {
    const document = buildGeoNamesToolGraphDocument({ spec, radiusKm: 25 });
    const lookup = document.nodes.find(
      (node) => node.id === PLACE_LOOKUP_NODE_IDS.lookup,
    );
    expect(lookup).toMatchObject({
      kind: "builtin",
      operator_id: "gis.geonames.lookup",
      operator_version: 1,
      config: { radius_km: 25, fuzzy: 1, max_rows: 10 },
    });
    expect(
      buildGeoNamesToolGraphDocument({ radiusKm: 0 }).nodes.find(
        (node) => node.id === PLACE_LOOKUP_NODE_IDS.lookup,
      )?.config,
    ).toEqual({ radius_km: 10 });
    expect(
      buildGeoNamesToolGraphDocument({ radiusKm: 900 }).nodes.find(
        (node) => node.id === PLACE_LOOKUP_NODE_IDS.lookup,
      )?.config,
    ).toEqual({ radius_km: 300 });
  });

  it("wires inputs into the lookup and the lookup into the output", () => {
    const document = buildGeoNamesToolGraphDocument({ spec });
    expect(
      document.edges.map((edge) => [
        `${edge.from_node}.${edge.from_port}`,
        `${edge.to_node}.${edge.to_port}`,
        edge.enabled,
      ]),
    ).toEqual([
      ["input-name.value", "geonames-lookup.name", true],
      ["input-near.value", "geonames-lookup.near", true],
      ["geonames-lookup.candidates", "output-candidates.value", true],
    ]);
  });

  it("lays the Graph out left to right", () => {
    const at = (id: string) =>
      buildGeoNamesToolGraphDocument({ spec }).nodes.find(
        (node) => node.id === id,
      )?.position.x ?? Number.NaN;
    expect(at("input-name")).toBe(at("input-near"));
    expect(at("input-name")).toBeLessThan(at("geonames-lookup"));
    expect(at("geonames-lookup")).toBeLessThan(at("output-candidates"));
  });

  it("drops the near input for a name-only lookup", () => {
    const document = buildGeoNamesToolGraphDocument({ spec, withNear: false });
    expect(
      graphInterface(definition(document)).inputs.map((p) => p.name),
    ).toEqual(["name"]);
    expect(document.edges.some((edge) => edge.to_port === "near")).toBe(false);
  });
});

describe("nextPlaceLookupGraphName", () => {
  it("takes the base name, then the first free number", () => {
    expect(nextPlaceLookupGraphName([{ name: "Main" }])).toBe(
      "GeoNames lookup",
    );
    expect(
      nextPlaceLookupGraphName([
        { name: "geonames lookup" },
        { name: "GeoNames lookup 2" },
      ]),
    ).toBe("GeoNames lookup 3");
    expect(nextPlaceLookupGraphName([{ name: "Atlas" }], "Atlas")).toBe(
      "Atlas 2",
    );
  });
});

describe("resolveGeoNamesCredentials", () => {
  it("offers nothing when no usable account exists", () => {
    expect(
      resolveGeoNamesCredentials(
        [credential("other", "openai"), credential("off", "geonames", false)],
        [],
        spec,
      ),
    ).toEqual({ credentials: [], hasDeploymentDefault: false, initial: null });
  });

  it("chooses the only usable account", () => {
    expect(
      resolveGeoNamesCredentials([credential("a")], [], spec),
    ).toMatchObject({
      credentials: [{ id: "a", label: "Account a" }],
      initial: "a",
    });
  });

  it("leaves several accounts for the person to choose", () => {
    expect(
      resolveGeoNamesCredentials([credential("a"), credential("b")], [], spec)
        .initial,
    ).toBeNull();
  });

  it("falls back to the deployment's own account", () => {
    const defaults = [
      { operatorId: "gis.geonames.lookup", secretName: "username" },
    ];
    expect(resolveGeoNamesCredentials([], defaults, null)).toEqual({
      credentials: [],
      hasDeploymentDefault: true,
      initial: DEPLOYMENT_DEFAULT_ACCOUNT,
    });
    expect(
      resolveGeoNamesCredentials([credential("a")], defaults, spec).initial,
    ).toBe("a");
  });
});

describe("geoNamesDeploymentDefaults", () => {
  const graph = definition();
  it("reads the deployment's account off any GeoNames step", () => {
    expect(
      geoNamesDeploymentDefaults([graph], {
        tool: {
          "geonames-lookup": {
            username: { remote: { deployment_default_available: true } },
          },
        },
      }),
    ).toEqual([{ operatorId: "gis.geonames.lookup", secretName: "username" }]);
  });

  it("knows nothing without a GeoNames step that says so", () => {
    expect(geoNamesDeploymentDefaults([graph], {})).toEqual([]);
    expect(
      geoNamesDeploymentDefaults([graph], {
        tool: {
          "geonames-lookup": {
            username: { remote: { deployment_default_available: false } },
          },
        },
      }),
    ).toEqual([]);
  });
});
