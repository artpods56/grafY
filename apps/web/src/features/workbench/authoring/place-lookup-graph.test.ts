import { describe, expect, it } from "vitest";

import type { ProjectCommand } from "@/lib/api";

import { artifactPortFixture, nodeSpecFixture } from "../test-fixtures";
import { graphInterface } from "./graph-interface";
import {
  geoNamesLookupCommands,
  sgkpLookupCommands,
  DEPLOYMENT_DEFAULT_ACCOUNT,
  geoNamesDeploymentDefaults,
  isGeoNamesLookupSpec,
  isSgkpLookupSpec,
  nextPlaceLookupGraphName,
  resolveGeoNamesCredentials,
  SGKP_LOOKUP_OPERATOR_ID,
  SGKP_MATCH_MODES,
  SGKP_MAX_RADIUS_KM,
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

const identity = { graphId: "tool", nodeId: "lookup", name: "Lookup" };

/** What a caller of the added Graph sees: each port's name, type and whether it must be fed. */
function calledPorts(commands: readonly ProjectCommand[]) {
  const face = graphInterface(
    {
      graphs: [
        { id: "tool", name: "Lookup", color: "#475569", empty_position: null },
      ],
      nodes: [{ ...placedStep(commands), position: { x: 0, y: 0 } }],
      edges: [],
      origins: [],
    },
    "tool",
    { nodes: [spec, sgkpSpec] },
  );
  const read = ({ port }: (typeof face.inputs)[number]) => [
    port.name,
    port.artifact_type?.id,
    port.required,
  ];
  return { inputs: face.inputs.map(read), outputs: face.outputs.map(read) };
}

/** The step one of the builders places. */
function placedStep(commands: readonly ProjectCommand[]) {
  const added = commands.find((command) => command.kind === "add_node");
  if (added?.kind !== "add_node") throw new Error("No step was added.");
  return added.node;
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

describe("geoNamesLookupCommands", () => {
  it("adds a frame with one unwired step and leaves both places to the server", () => {
    const commands = geoNamesLookupCommands({ ...identity, spec });

    expect(commands).toEqual([
      {
        kind: "create_graph",
        graph_id: "tool",
        name: "Lookup",
        color: "#475569",
        member_assignments: [],
      },
      {
        kind: "add_node",
        node: {
          id: "lookup",
          graph_id: "tool",
          kind: "builtin",
          operator_id: "gis.geonames.lookup",
          operator_version: 1,
          config: { radius_km: 10, fuzzy: 1, max_rows: 10 },
          input_plugs: [],
          artifact_type_bindings: [],
          refresh_generation: 0,
        },
      },
    ]);
  });

  it("publishes the step's own ports as the Graph's", () => {
    const commands = geoNamesLookupCommands({ ...identity, spec });

    expect(calledPorts(commands)).toEqual(LOOKUP_FACE);
  });

  it.each([
    [25, 25],
    [0, 10],
    [900, 300],
  ])("turns a radius of %s km into %s", (radiusKm, radius_km) => {
    const commands = geoNamesLookupCommands({ ...identity, radiusKm });

    expect(placedStep(commands).config).toEqual({ radius_km });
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

describe("sgkpLookupCommands", () => {
  type Options = Partial<Parameters<typeof sgkpLookupCommands>[0]>;

  function sgkpConfig(options: Options) {
    return placedStep(sgkpLookupCommands({ ...identity, ...options })).config;
  }

  it("publishes the step's own ports as the Graph's", () => {
    const commands = sgkpLookupCommands({ ...identity, spec: sgkpSpec });

    expect(calledPorts(commands)).toEqual(LOOKUP_FACE);
  });

  it.each<[string, Options, Record<string, unknown>]>([
    [
      "the spec's defaults",
      { spec: sgkpSpec },
      {
        scope: "headwords",
        match_mode: "contains",
        radius_km: 5,
        include_unlocalized: true,
      },
    ],
    [
      "the chosen overrides",
      {
        spec: sgkpSpec,
        scope: "everywhere",
        matchMode: "exact",
        radiusKm: 40,
        includeUnlocalized: false,
      },
      {
        scope: "everywhere",
        match_mode: "exact",
        radius_km: 40,
        include_unlocalized: false,
      },
    ],
    [
      "its own defaults when the catalog says nothing",
      { scope: "powiat_name", matchMode: "starts_with" },
      {
        scope: "powiat_name",
        match_mode: "starts_with",
        radius_km: null,
        include_unlocalized: true,
      },
    ],
  ])("configures the step from %s", (_, options, expected) => {
    const config = sgkpConfig(options);

    expect(config).toEqual(expected);
  });

  it.each<[Options, number | null]>([
    // No radius and no catalog default: the atlas is not asked to cut anything.
    [{}, null],
    [{ radiusKm: null }, null],
    [{ radiusKm: 0 }, null],
    [{ radiusKm: Number.NaN }, null],
    [{ radiusKm: 25 }, 25],
    [{ radiusKm: 900 }, 900],
    [{ radiusKm: 5000 }, SGKP_MAX_RADIUS_KM],
    // A catalog that ships a radius keeps it until the caller names another.
    [{ spec: sgkpSpec }, 5],
    [{ spec: sgkpSpec, radiusKm: 40 }, 40],
  ])("asks for every match unless a radius is chosen", (options, radius) => {
    const config = sgkpConfig(options);

    expect(config?.radius_km).toBe(radius);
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
  const nodes = [
    {
      id: "lookup",
      operator_id: "gis.geonames.lookup",
      operator_version: 1,
    },
  ];

  it("reads the deployment's account off any GeoNames step", () => {
    const defaults = geoNamesDeploymentDefaults(nodes, {
      lookup: { username: { remote: { deployment_default_available: true } } },
    });

    expect(defaults).toEqual([
      { operatorId: "gis.geonames.lookup", secretName: "username" },
    ]);
  });

  it.each([
    ["is missing", {}],
    [
      "has none",
      {
        lookup: {
          username: { remote: { deployment_default_available: false } },
        },
      },
    ],
  ])("knows nothing when the step's status %s", (_, statuses) => {
    const defaults = geoNamesDeploymentDefaults(nodes, statuses);

    expect(defaults).toEqual([]);
  });
});
