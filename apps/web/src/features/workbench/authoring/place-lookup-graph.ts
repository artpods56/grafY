/**
 * A sibling Graph that looks a place up in GeoNames, built for a Review that
 * wants place candidates without placing a step on the Graph under review
 * (ADR 0032). The Graph is an ordinary callable Graph: `name` and optional
 * `near` inputs, one `gis.geonames.lookup@1` step, and a `candidates` output.
 * A live-tool pane calls it through its public interface.
 *
 * No React, no DOM, no fetch.
 */
import type {
  Credential,
  GraphDefinition,
  NodeSpec,
  SavedGraphDocument,
  SavedGraphEdge,
  SavedGraphNode,
} from "@/lib/api";

import { emptyGraphPresentation } from "../artifacts/artifact-viewer";
import { nodeSecretInputs } from "./node-secrets";
import {
  GRAPH_ARTIFACT_TYPE_VARIABLE,
  GRAPH_BOUNDARY_OPERATOR_VERSION,
  GRAPH_BOUNDARY_PORT,
  GRAPH_INPUT_OPERATOR_ID,
  GRAPH_OUTPUT_OPERATOR_ID,
} from "./project-graphs";
import { defaultNodeConfig } from "./types";

export const GEONAMES_LOOKUP_OPERATOR_ID = "gis.geonames.lookup";
export const GEONAMES_LOOKUP_OPERATOR_VERSION = 1;
/** The GeoNames step's credential slot (`USERNAME` in the gis plugin). */
export const GEONAMES_USERNAME_SECRET = "username";
export const GEONAMES_PROVIDER_KIND = "geonames";
/** `GeoNamesLookupConfig.radius_km`: greater than 0, at most 300. */
export const GEONAMES_DEFAULT_RADIUS_KM = 10;
export const GEONAMES_MAX_RADIUS_KM = 300;

/** Node ids inside the generated Graph; each Graph's ids are its own. */
export const PLACE_LOOKUP_NODE_IDS = {
  name: "input-name",
  near: "input-near",
  lookup: "geonames-lookup",
  candidates: "output-candidates",
} as const;

const SCALAR_TEXT = { id: "scalar.text", schema_version: 1 } as const;
const GEO_POINT = { id: "geo.point", schema_version: 1 } as const;
const GEO_PLACE_CANDIDATES = {
  id: "geo.place_candidates",
  schema_version: 1,
} as const;

/** True for the catalog entry this builder places. */
export function isGeoNamesLookupSpec(spec: NodeSpec): boolean {
  return (
    spec.operator_id === GEONAMES_LOOKUP_OPERATOR_ID &&
    spec.operator_version === GEONAMES_LOOKUP_OPERATOR_VERSION
  );
}

export interface GeoNamesToolGraphOptions {
  /** The installed spec, for its config defaults. Absent: the server fills them. */
  readonly spec?: NodeSpec | null;
  readonly radiusKm?: number;
  /** False builds a name-only lookup with no `near` input. Default true. */
  readonly withNear?: boolean;
}

function clampRadius(radiusKm: number | undefined): number {
  if (radiusKm === undefined || !Number.isFinite(radiusKm) || radiusKm <= 0)
    return GEONAMES_DEFAULT_RADIUS_KM;
  return Math.min(radiusKm, GEONAMES_MAX_RADIUS_KM);
}

function boundaryNode(
  id: string,
  operatorId: string,
  position: { x: number; y: number },
  config: Record<string, unknown>,
  artifactType: { id: string; schema_version: number },
): SavedGraphNode {
  return {
    id,
    kind: "builtin",
    operator_id: operatorId,
    operator_version: GRAPH_BOUNDARY_OPERATOR_VERSION,
    position,
    config,
    input_plugs: [],
    artifact_type_bindings: [
      { variable: GRAPH_ARTIFACT_TYPE_VARIABLE, artifact_type: artifactType },
    ],
  };
}

function edge(
  id: string,
  fromNode: string,
  fromPort: string,
  toNode: string,
  toPort: string,
): SavedGraphEdge {
  return {
    id,
    from_node: fromNode,
    from_port: fromPort,
    to_node: toNode,
    to_port: toPort,
    enabled: true,
    collection_mode: "direct",
    conversion_path: [],
  };
}

/**
 * The document of a callable GeoNames lookup Graph, laid out left to right:
 * inputs, the lookup step, the output.
 */
export function buildGeoNamesToolGraphDocument(
  options: GeoNamesToolGraphOptions = {},
): SavedGraphDocument {
  const withNear = options.withNear ?? true;
  const ids = PLACE_LOOKUP_NODE_IDS;
  const config = {
    ...(options.spec ? defaultNodeConfig(options.spec) : {}),
    radius_km: clampRadius(options.radiusKm),
  };
  const nodes: SavedGraphNode[] = [
    boundaryNode(
      ids.name,
      GRAPH_INPUT_OPERATOR_ID,
      { x: 0, y: 0 },
      { public_name: "name", required: true },
      SCALAR_TEXT,
    ),
  ];
  const edges: SavedGraphEdge[] = [
    edge("edge-name", ids.name, GRAPH_BOUNDARY_PORT, ids.lookup, "name"),
  ];
  if (withNear) {
    nodes.push(
      boundaryNode(
        ids.near,
        GRAPH_INPUT_OPERATOR_ID,
        { x: 0, y: 240 },
        { public_name: "near", required: false },
        GEO_POINT,
      ),
    );
    edges.push(
      edge("edge-near", ids.near, GRAPH_BOUNDARY_PORT, ids.lookup, "near"),
    );
  }
  nodes.push(
    {
      id: ids.lookup,
      kind: "builtin",
      operator_id: GEONAMES_LOOKUP_OPERATOR_ID,
      operator_version: GEONAMES_LOOKUP_OPERATOR_VERSION,
      position: { x: 380, y: 80 },
      config,
      input_plugs: [],
      artifact_type_bindings: [],
    },
    boundaryNode(
      ids.candidates,
      GRAPH_OUTPUT_OPERATOR_ID,
      { x: 760, y: 120 },
      { public_name: "candidates" },
      GEO_PLACE_CANDIDATES,
    ),
  );
  edges.push(
    edge(
      "edge-candidates",
      ids.lookup,
      "candidates",
      ids.candidates,
      GRAPH_BOUNDARY_PORT,
    ),
  );
  return {
    schema_version: 7,
    nodes,
    edges,
    origins: [],
    agents: [],
    presentation: emptyGraphPresentation(),
  };
}

/**
 * A Graph name no other Graph of the Project holds: `GeoNames lookup`, then
 * `GeoNames lookup 2`, `GeoNames lookup 3`, …
 */
export function nextPlaceLookupGraphName(
  graphs: readonly Pick<GraphDefinition, "name">[],
  baseName = "GeoNames lookup",
): string {
  const taken = new Set<string>();
  for (const graph of graphs) taken.add(graph.name.trim().toLowerCase());
  if (!taken.has(baseName.toLowerCase())) return baseName;
  let suffix = 2;
  while (taken.has(`${baseName} ${suffix}`.toLowerCase())) suffix += 1;
  return `${baseName} ${suffix}`;
}

/** Stands for the deployment's own GeoNames account in an account picker. */
export const DEPLOYMENT_DEFAULT_ACCOUNT = ":deployment-default";

export interface GeoNamesCredentialDefault {
  readonly operatorId: string;
  readonly secretName: string;
}

export interface GeoNamesAccounts {
  /** Usable Workspace credentials for GeoNames, in listing order. */
  readonly credentials: readonly {
    readonly id: string;
    readonly label: string;
  }[];
  /** The deployment supplies a GeoNames username of its own. */
  readonly hasDeploymentDefault: boolean;
  /**
   * The account to start from: the only credential, else the deployment
   * default, else `null` (none, or several to choose from).
   */
  readonly initial: string | null;
}

/**
 * The GeoNames accounts a new lookup Graph can use, the way the engine picker
 * reads them: exactly one usable credential is chosen for the person.
 */
export function resolveGeoNamesCredentials(
  credentials: readonly Pick<
    Credential,
    "id" | "label" | "provider_kind" | "usable"
  >[],
  deploymentDefaults: readonly GeoNamesCredentialDefault[],
  spec: NodeSpec | null | undefined,
): GeoNamesAccounts {
  const slot = spec
    ? nodeSecretInputs(spec).find(
        (secret) => secret.name === GEONAMES_USERNAME_SECRET,
      )
    : undefined;
  const providerKind = slot?.providerKind ?? GEONAMES_PROVIDER_KIND;
  const usable = credentials
    .filter(
      (credential) =>
        credential.usable && credential.provider_kind === providerKind,
    )
    .map((credential) => ({ id: credential.id, label: credential.label }));
  const hasDeploymentDefault = deploymentDefaults.some(
    (entry) =>
      entry.operatorId === GEONAMES_LOOKUP_OPERATOR_ID &&
      entry.secretName === GEONAMES_USERNAME_SECRET,
  );
  let initial: string | null = null;
  if (usable.length === 1) initial = usable[0]?.id ?? null;
  else if (usable.length === 0 && hasDeploymentDefault)
    initial = DEPLOYMENT_DEFAULT_ACCOUNT;
  return { credentials: usable, hasDeploymentDefault, initial };
}

/** Per Graph, per node, per credential slot: what the server says of it. */
type SlotStatusesByGraph = Readonly<
  Record<
    string,
    Readonly<
      Record<
        string,
        Readonly<
          Record<
            string,
            {
              readonly remote?: {
                readonly deployment_default_available?: boolean;
              } | null;
            }
          >
        >
      >
    >
  >
>;

/**
 * Whether the deployment supplies its own GeoNames username, as far as any
 * GeoNames step in the Project has been told. The server reports it per slot
 * only, so a Project with no GeoNames step yet cannot know.
 */
export function geoNamesDeploymentDefaults(
  graphs: readonly Pick<GraphDefinition, "id" | "document">[],
  statusesByGraph: SlotStatusesByGraph,
): GeoNamesCredentialDefault[] {
  for (const graph of graphs) {
    const statuses = statusesByGraph[graph.id];
    if (!statuses) continue;
    for (const node of graph.document.nodes) {
      if (
        node.operator_id !== GEONAMES_LOOKUP_OPERATOR_ID ||
        node.operator_version !== GEONAMES_LOOKUP_OPERATOR_VERSION
      )
        continue;
      const slot = statuses[node.id]?.[GEONAMES_USERNAME_SECRET];
      if (slot?.remote?.deployment_default_available)
        return [
          {
            operatorId: GEONAMES_LOOKUP_OPERATOR_ID,
            secretName: GEONAMES_USERNAME_SECRET,
          },
        ];
    }
  }
  return [];
}
