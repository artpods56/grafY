/**
 * The Graphs that look a place up — GeoNames and the historical SGKP
 * dictionary — built for a Review that wants place candidates without wiring a
 * step into the flow under review (ADR 0032). Each is a frame of its own on the
 * Project's canvas with one lookup step in it and nothing wired to it, so the
 * step's own ports are the Graph's (ADR 0040): a `name` input, an optional
 * `near` input and a `candidates` output. A live-tool pane calls it through
 * that interface.
 *
 * The output is `table.data@1`: one row per place, so table and GIS steps
 * compose with the result and a place with no coordinates keeps its row.
 *
 * No React, no DOM, no fetch.
 */
import type {
  CanvasGraph,
  CanvasNode,
  Credential,
  NodeSpec,
  ProjectCommand,
} from "@/lib/api";

import { DEFAULT_CANVAS_COLOR } from "./annotations";
import { nodeSecretInputs } from "./node-secrets";
import { defaultNodeConfig } from "./types";

export const GEONAMES_LOOKUP_OPERATOR_ID = "gis.geonames.lookup";
export const GEONAMES_LOOKUP_OPERATOR_VERSION = 1;
/** The GeoNames step's credential slot (`USERNAME` in the gis plugin). */
export const GEONAMES_USERNAME_SECRET = "username";
export const GEONAMES_PROVIDER_KIND = "geonames";
/** `GeoNamesLookupConfig.radius_km`: greater than 0, at most 300. */
export const GEONAMES_DEFAULT_RADIUS_KM = 10;
export const GEONAMES_MAX_RADIUS_KM = 300;

/** The SGKP historical dictionary (`Słownik geograficzny Królestwa Polskiego`). */
export const SGKP_LOOKUP_OPERATOR_ID = "gis.sgkp.lookup";
export const SGKP_LOOKUP_OPERATOR_VERSION = 1;
/** `SgkpLookupConfig.scope`: where in the dictionary to search. */
export const SGKP_SCOPES = [
  "headwords",
  "everywhere",
  "powiat_name",
  "powiat_id",
] as const;
export type SgkpScope = (typeof SGKP_SCOPES)[number];
/** `SgkpLookupConfig.match_mode`: how the name has to read. */
export const SGKP_MATCH_MODES = [
  "contains",
  "exact",
  "starts_with",
  "regex",
] as const;
export type SgkpMatchMode = (typeof SGKP_MATCH_MODES)[number];
/**
 * `SgkpLookupConfig.radius_km`: greater than 0, at most 1000, and unset by
 * design. It only drops localized matches beyond a point, so a lookup with no
 * radius returns every entry the atlas has, which is what a search for a place
 * that no longer exists needs.
 */
export const SGKP_MAX_RADIUS_KM = 1000;

/** True for the catalog entry this builder places. */
export function isGeoNamesLookupSpec(spec: NodeSpec): boolean {
  return (
    spec.operator_id === GEONAMES_LOOKUP_OPERATOR_ID &&
    spec.operator_version === GEONAMES_LOOKUP_OPERATOR_VERSION
  );
}

/** True for the SGKP catalog entry `sgkpLookupCommands` places. */
export function isSgkpLookupSpec(spec: NodeSpec): boolean {
  return (
    spec.operator_id === SGKP_LOOKUP_OPERATOR_ID &&
    spec.operator_version === SGKP_LOOKUP_OPERATOR_VERSION
  );
}

/** The new Graph and its step. Both ids are the caller's, to bind a key by. */
export interface LookupGraphIdentity {
  readonly graphId: string;
  readonly nodeId: string;
  readonly name: string;
}

export interface GeoNamesLookupOptions extends LookupGraphIdentity {
  /** The installed spec, for its config defaults. Absent: the server fills them. */
  readonly spec?: NodeSpec | null;
  readonly radiusKm?: number;
}

export interface SgkpLookupOptions extends LookupGraphIdentity {
  /** The installed spec, for its config defaults. Absent: the server fills them. */
  readonly spec?: NodeSpec | null;
  readonly scope?: SgkpScope;
  readonly matchMode?: SgkpMatchMode;
  /** Absent leaves the catalog's default; `null` asks for no radius at all. */
  readonly radiusKm?: number | null;
  /** False asks only for entries the dictionary gives a point for. */
  readonly includeUnlocalized?: boolean;
}

/** A radius the source will answer with, or nothing when the value is not one. */
function usableRadius(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? value
    : null;
}

function clampGeoNamesRadius(radiusKm: number | undefined): number {
  const picked = usableRadius(radiusKm) ?? GEONAMES_DEFAULT_RADIUS_KM;
  return Math.min(picked, GEONAMES_MAX_RADIUS_KM);
}

/**
 * The radius the SGKP step asks for: the caller's when it chose one, the
 * catalog's when it did not, and no radius otherwise. Unset is a real answer
 * here, not a missing one — it is how the Graph asks for every entry the atlas
 * has, however far from the point it happens to be.
 */
function sgkpRadiusKm(
  chosen: number | null | undefined,
  specDefault: unknown,
): number | null {
  if (chosen === undefined) return usableRadius(specDefault);
  const picked = usableRadius(chosen);
  return picked === null ? null : Math.min(picked, SGKP_MAX_RADIUS_KM);
}

/**
 * A frame of one unwired step. Neither has a position: the server finds the
 * frame a free place on the canvas and puts the step inside it.
 */
function lookupCommands(
  { graphId, nodeId, name }: LookupGraphIdentity,
  operatorId: string,
  operatorVersion: number,
  config: Record<string, unknown>,
): ProjectCommand[] {
  return [
    {
      kind: "create_graph",
      graph_id: graphId,
      name,
      color: DEFAULT_CANVAS_COLOR,
      member_assignments: [],
    },
    {
      kind: "add_node",
      node: {
        id: nodeId,
        graph_id: graphId,
        kind: "builtin",
        operator_id: operatorId,
        operator_version: operatorVersion,
        config,
        input_plugs: [],
        artifact_type_bindings: [],
        refresh_generation: 0,
      },
    },
  ];
}

/** Add a callable GeoNames lookup Graph to the canvas. */
export function geoNamesLookupCommands(
  options: GeoNamesLookupOptions,
): ProjectCommand[] {
  return lookupCommands(
    options,
    GEONAMES_LOOKUP_OPERATOR_ID,
    GEONAMES_LOOKUP_OPERATOR_VERSION,
    {
      ...(options.spec ? defaultNodeConfig(options.spec) : {}),
      radius_km: clampGeoNamesRadius(options.radiusKm),
    },
  );
}

/**
 * Add a callable SGKP lookup Graph: the same shape as GeoNames' around a
 * different source. A name is required, a point is optional because a
 * historical dictionary is often searched for a place that no longer exists, and
 * the answer is a `table.data@1` whose rows may carry no coordinates at all.
 */
export function sgkpLookupCommands(
  options: SgkpLookupOptions,
): ProjectCommand[] {
  const specConfig: Record<string, unknown> = options.spec
    ? defaultNodeConfig(options.spec)
    : {};
  const config: Record<string, unknown> = {
    ...specConfig,
    radius_km: sgkpRadiusKm(options.radiusKm, specConfig.radius_km),
    // Stated rather than inherited: a Review that searches a historical
    // dictionary is asking about places that no longer have coordinates.
    include_unlocalized: options.includeUnlocalized ?? true,
  };
  if (options.scope !== undefined) config.scope = options.scope;
  if (options.matchMode !== undefined) config.match_mode = options.matchMode;
  return lookupCommands(
    options,
    SGKP_LOOKUP_OPERATOR_ID,
    SGKP_LOOKUP_OPERATOR_VERSION,
    config,
  );
}

/**
 * A Graph name no other Graph of the Project holds: `GeoNames lookup`, then
 * `GeoNames lookup 2`, `GeoNames lookup 3`, … The same helper serves the SGKP
 * sibling under its own base name.
 */
export function nextPlaceLookupGraphName(
  graphs: readonly Pick<CanvasGraph, "name">[],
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

/** Per node, per credential slot: what the server says of it. */
type SlotStatuses = Readonly<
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
>;

/**
 * Whether the deployment supplies its own GeoNames username, as far as any
 * GeoNames step in the Project has been told. The server reports it per slot
 * only, so a Project with no GeoNames step yet cannot know.
 */
export function geoNamesDeploymentDefaults(
  nodes: readonly Pick<CanvasNode, "id" | "operator_id" | "operator_version">[],
  statuses: SlotStatuses,
): GeoNamesCredentialDefault[] {
  for (const node of nodes) {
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
  return [];
}
