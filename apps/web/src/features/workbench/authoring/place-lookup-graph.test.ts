import { describe, expect, it } from "vitest";

import type { GraphDefinition } from "@/lib/api";

import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";
import { graphInterface } from "./graph-interface";
import {
  buildGeoNamesToolGraphDocument,
  buildSgkpToolGraphDocument,
  DEPLOYMENT_DEFAULT_ACCOUNT,
  geoNamesDeploymentDefaults,
  isGeoNamesLookupSpec,
  isSgkpLookupSpec,
  nextPlaceLookupGraphName,
  PLACE_LOOKUP_NODE_IDS,
  resolveGeoNamesCredentials,
  SGKP_LOOKUP_OPERATOR_ID,
  SGKP_MATCH_MODES,
  SGKP_MAX_RADIUS_KM,
  SGKP_NODE_IDS,
  SGKP_SCOPES,
} from "./place-lookup-graph";

/** The ports both lookup steps declare. */
const lookupPorts = {
  inputs: [
    artifactPortFixture({
      name: "name",
      direction: "input",
      required: true,
      artifact_type: { id: "scalar.text", schema_version: 1 },
    }),
    artifactPortFixture({
      name: "near",
      direction: "input",
      required: false,
      artifact_type: { id: "geo.point", schema_version: 1 },
    }),
  ],
  outputs: [
    artifactPortFixture({
      name: "candidates",
      direction: "output",
      required: true,
      artifact_type: { id: "table.data", schema_version: 1 },
    }),
  ],
};

const spec = nodeSpecFixture({
  ...lookupPorts,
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

const sgkpSpec = nodeSpecFixture({
  ...lookupPorts,
  operator_id: "gis.sgkp.lookup",
  config_schema: {
    type: "object",
    properties: {
      scope: { type: "string", default: "headwords" },
      match_mode: { type: "string", default: "contains" },
      radius_km: { type: "number", default: 5 },
      include_unlocalized: { type: "boolean", default: true },
    },
  },
});

function definition(
  document = buildGeoNamesToolGraphDocument({ spec }),
): GraphDefinition {
  return { id: "tool", name: "GeoNames lookup", document };
}

/** What a caller of the Graph sees: each port's name, type and whether it must be fed. */
function calledPorts(graph: GraphDefinition) {
  const face = graphInterface([graph], graph.id, { nodes: [spec, sgkpSpec] });
  const read = ({ port }: (typeof face.inputs)[number]) => [
    port.name,
    port.artifact_type?.id,
    port.required,
  ];
  return { inputs: face.inputs.map(read), outputs: face.outputs.map(read) };
}

const LOOKUP_FACE = {
  inputs: [
    ["name", "scalar.text", true],
    ["near", "geo.point", false],
  ],
  outputs: [["candidates", "table.data", true]],
};

function credential(
  id: string,
  provider_kind = "geonames",
  usable = true,
): { id: string; label: string; provider_kind: string; usable: boolean } {
  return { id, label: `Account ${id}`, provider_kind, usable };
}

describe("buildGeoNamesToolGraphDocument", () => {
  it("publishes the step's own ports as the Graph's", () => {
    expect(calledPorts(definition())).toEqual(LOOKUP_FACE);
  });

  it("holds one unwired step", () => {
    const document = buildGeoNamesToolGraphDocument({ spec });

    expect(document.schema_version).toBe(7);
    expect(document.nodes.map((node) => node.id)).toEqual([
      PLACE_LOOKUP_NODE_IDS.lookup,
    ]);
    expect(document.edges).toEqual([]);
    expect(document.origins).toEqual([]);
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

  it("numbers an SGKP sibling the same way", () => {
    expect(nextPlaceLookupGraphName([{ name: "Main" }], "SGKP lookup")).toBe(
      "SGKP lookup",
    );
    expect(
      nextPlaceLookupGraphName(
        [{ name: "GeoNames lookup" }, { name: "SGKP lookup" }],
        "SGKP lookup",
      ),
    ).toBe("SGKP lookup 2");
    expect(
      nextPlaceLookupGraphName(
        [{ name: "sgkp lookup 2" }, { name: "SGKP lookup" }],
        "SGKP lookup",
      ),
    ).toBe("SGKP lookup 3");
  });
});

describe("isSgkpLookupSpec", () => {
  it("names the SGKP catalog entry and nothing else", () => {
    expect(isSgkpLookupSpec(sgkpSpec)).toBe(true);
    expect(isSgkpLookupSpec(spec)).toBe(false);
    expect(
      isSgkpLookupSpec(
        nodeSpecFixture({
          operator_id: SGKP_LOOKUP_OPERATOR_ID,
          operator_version: 2,
        }),
      ),
    ).toBe(false);
    expect(isGeoNamesLookupSpec(sgkpSpec)).toBe(false);
  });
});

describe("buildSgkpToolGraphDocument", () => {
  function sgkpDefinition(
    document = buildSgkpToolGraphDocument({ spec: sgkpSpec }),
  ) {
    return { id: "sgkp", name: "SGKP lookup", document };
  }

  it("publishes the step's own ports as the Graph's", () => {
    expect(calledPorts(sgkpDefinition())).toEqual(LOOKUP_FACE);
  });

  it("keeps the spec's defaults and applies the chosen overrides", () => {
    const config = (
      options: Parameters<typeof buildSgkpToolGraphDocument>[0],
    ) =>
      buildSgkpToolGraphDocument({ spec: sgkpSpec, ...options }).nodes.find(
        (node) => node.id === SGKP_NODE_IDS.lookup,
      )?.config;
    expect(config({})).toEqual({
      scope: "headwords",
      match_mode: "contains",
      radius_km: 5,
      include_unlocalized: true,
    });
    expect(
      config({ scope: "everywhere", matchMode: "exact", radiusKm: 40 }),
    ).toEqual({
      scope: "everywhere",
      match_mode: "exact",
      radius_km: 40,
      include_unlocalized: true,
    });
    expect(config({ includeUnlocalized: false })).toMatchObject({
      include_unlocalized: false,
    });
  });

  it("carries its own defaults when the catalog says nothing", () => {
    const lookup = buildSgkpToolGraphDocument({
      scope: "powiat_name",
      matchMode: "starts_with",
    }).nodes.find((node) => node.id === SGKP_NODE_IDS.lookup);
    expect(lookup).toMatchObject({
      kind: "builtin",
      operator_id: "gis.sgkp.lookup",
      operator_version: 1,
      config: {
        scope: "powiat_name",
        match_mode: "starts_with",
        radius_km: null,
        include_unlocalized: true,
      },
    });
  });

  it("asks for every match unless a radius is chosen", () => {
    const radius = (
      options: Parameters<typeof buildSgkpToolGraphDocument>[0],
    ) =>
      buildSgkpToolGraphDocument(options).nodes.find(
        (node) => node.id === SGKP_NODE_IDS.lookup,
      )?.config?.radius_km;
    // No radius and no catalog default: the atlas is not asked to cut anything.
    expect(radius({})).toBeNull();
    expect(radius({ radiusKm: null })).toBeNull();
    expect(radius({ radiusKm: 0 })).toBeNull();
    expect(radius({ radiusKm: Number.NaN })).toBeNull();
    expect(radius({ radiusKm: 25 })).toBe(25);
    expect(radius({ radiusKm: 900 })).toBe(900);
    expect(radius({ radiusKm: 5000 })).toBe(SGKP_MAX_RADIUS_KM);
    // A catalog that ships a radius keeps it until the caller names another.
    expect(radius({ spec: sgkpSpec })).toBe(5);
    expect(radius({ spec: sgkpSpec, radiusKm: 40 })).toBe(40);
  });

  it("offers only the scopes and match modes the source has", () => {
    expect([...SGKP_SCOPES]).toEqual([
      "headwords",
      "everywhere",
      "powiat_name",
      "powiat_id",
    ]);
    expect([...SGKP_MATCH_MODES]).toEqual([
      "contains",
      "exact",
      "starts_with",
      "regex",
    ]);
  });

  it("numbers its own nodes, not GeoNames'", () => {
    const ids = buildSgkpToolGraphDocument({ spec: sgkpSpec }).nodes.map(
      (node) => node.id,
    );
    expect(ids).toContain("sgkp-lookup");
    expect(ids).not.toContain(PLACE_LOOKUP_NODE_IDS.lookup);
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
