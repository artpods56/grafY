import type {
  ArtifactTypeKey,
  ArtifactTypeSpec,
  CatalogArea,
  CatalogTask,
  NodeRegistry,
  NodeSpec,
  Port,
} from "@/lib/api";

import {
  connectionRoutesForPorts,
  type ConnectionRoute,
  type HandleFeedIntent,
} from "./connection-routes";
import { artifactTypeKey } from "../artifacts/artifact-type-key";
import { schemaFields } from "../config-ui/config-schema";
import {
  acceptedPortShapes,
  portArtifactType,
  portArtifactTypeVariable,
  portHasInstancePlugs,
  portMetaForPort,
  type PortMeta,
} from "./types";
import { routesForHandleFeed } from "./connection-feeds";
import {
  isLegacyGraphBoundary,
  isProjectGraphCallSpec,
} from "./project-graphs";

export type CatalogFilterKind =
  | "all"
  | "artifact"
  | "single"
  | "sequence"
  | "any-artifact"
  | "area"
  | "input-nodes";

export type CatalogFilterId =
  | "all"
  | "single"
  | "sequence"
  | "any-artifact"
  | "input-nodes"
  | `artifact:${string}@${number}`
  | `area:${string}`;

export interface CatalogFilter {
  id: CatalogFilterId;
  kind: CatalogFilterKind;
  title: string;
  artifactKey?: ArtifactTypeKey;
  /** An area tab matches the nodes of these Tasks. */
  taskSlugs?: readonly string[];
}

export interface ContextualRouteChoice {
  /** Port on the candidate (new) node that participates in the edge. */
  candidatePort: Port;
  route: ConnectionRoute;
  collectionMode: "direct" | "map";
  /** True when the candidate node's input needs an ordered instance plug (downstream inserts). */
  usesInstancePlug: boolean;
}

export interface ContextualCandidate {
  spec: NodeSpec;
  choices: readonly ContextualRouteChoice[];
}

export function catalogNodeKey(spec: NodeSpec): string {
  return `${spec.operator_id}@${spec.operator_version}`;
}

export function artifactFilterId(key: ArtifactTypeKey): CatalogFilterId {
  return `artifact:${artifactTypeKey(key)}`;
}

export function areaFilterId(slug: string): CatalogFilterId {
  return `area:${slug}`;
}

/** Restricts results to nodes that take no inputs because they are inputs themselves. */
export const INPUT_NODES_FILTER: CatalogFilter = {
  id: "input-nodes",
  kind: "input-nodes",
  title: "Input nodes",
};

/** The plugin a node ships in. The registry always lists it; a miss is a bug. */
export function catalogPlugin(
  registry: NodeRegistry,
  slug: string,
): NodeRegistry["plugins"][number] {
  const plugin = registry.plugins.find((candidate) => candidate.slug === slug);
  if (!plugin) {
    throw new Error(`Node registry is missing owner plugin "${slug}".`);
  }
  return plugin;
}

function portDeclaresArtifact(port: Port, key: ArtifactTypeKey): boolean {
  const artifactType = portArtifactType(port);
  return (
    artifactType?.id === key.id &&
    artifactType.schema_version === key.schema_version
  );
}

function portIsAnyArtifact(port: Port): boolean {
  return (
    portArtifactTypeVariable(port) != null && portArtifactType(port) == null
  );
}

function nodeDeclaresArtifact(spec: NodeSpec, key: ArtifactTypeKey): boolean {
  return [...spec.inputs, ...spec.outputs].some((port) =>
    portDeclaresArtifact(port, key),
  );
}

function nodeMatchesShapeFilter(spec: NodeSpec, shape: Port["shape"]): boolean {
  if (spec.outputs.some((port) => port.shape === shape)) return true;
  return spec.inputs.some((port) => acceptedPortShapes(port).includes(shape));
}

function nodeMatchesAnyArtifact(spec: NodeSpec): boolean {
  return [...spec.inputs, ...spec.outputs].some(portIsAnyArtifact);
}

function artifactTitle(registry: NodeRegistry, key: ArtifactTypeKey): string {
  return (
    registry.artifact_types.find(
      (artifact) =>
        artifact.key.id === key.id &&
        artifact.key.schema_version === key.schema_version,
    )?.title ?? key.id
  );
}

/** The Tasks this Workspace sees, in the deployment's curated order. */
export function visibleCatalogTasks(registry: NodeRegistry): CatalogTask[] {
  return registry.tasks.filter((task) => task.catalog_visible);
}

/** Area tabs, in the fixed area order, for areas with a Task to show. */
export function buildSourceFilters(
  registry: NodeRegistry,
): readonly [CatalogFilter, ...CatalogFilter[]] {
  const tasks = visibleCatalogTasks(registry);
  const areaTabs = registry.areas.flatMap((area): CatalogFilter[] => {
    const taskSlugs = tasks
      .filter((task) => task.area === area.slug)
      .map((task) => task.slug);
    if (taskSlugs.length === 0) return [];
    return [
      {
        id: areaFilterId(area.slug),
        kind: "area",
        title: area.title,
        taskSlugs,
      },
    ];
  });
  return [{ id: "all", kind: "all", title: "All" }, ...areaTabs];
}

/** Build browse filters from registered artifact types plus fixed shape filters. */
export function buildCatalogFilters(
  registry: NodeRegistry,
): readonly CatalogFilter[] {
  const titleCounts = new Map<string, number>();
  for (const artifact of registry.artifact_types) {
    titleCounts.set(artifact.title, (titleCounts.get(artifact.title) ?? 0) + 1);
  }

  const artifactFilters = [...registry.artifact_types]
    .slice()
    .sort((left, right) => {
      const byTitle = left.title.localeCompare(right.title);
      if (byTitle !== 0) return byTitle;
      return artifactTypeKey(left.key).localeCompare(
        artifactTypeKey(right.key),
      );
    })
    .map((artifact): CatalogFilter => {
      const showVersion = (titleCounts.get(artifact.title) ?? 0) > 1;
      return {
        id: artifactFilterId(artifact.key),
        kind: "artifact",
        title: showVersion
          ? `${artifact.title} · v${artifact.key.schema_version}`
          : artifact.title,
        artifactKey: artifact.key,
      };
    });

  return [
    { id: "all", kind: "all", title: "All steps" },
    ...artifactFilters,
    { id: "single", kind: "single", title: "One item" },
    { id: "sequence", kind: "sequence", title: "Lists" },
    { id: "any-artifact", kind: "any-artifact", title: "Any kind" },
  ];
}

export function catalogNodesForFilter(
  nodes: readonly NodeSpec[],
  filter: CatalogFilter,
): readonly NodeSpec[] {
  switch (filter.kind) {
    case "all":
      return nodes;
    case "artifact":
      return filter.artifactKey
        ? nodes.filter((spec) =>
            nodeDeclaresArtifact(spec, filter.artifactKey!),
          )
        : [];
    case "single":
      return nodes.filter((spec) => nodeMatchesShapeFilter(spec, "one"));
    case "sequence":
      return nodes.filter((spec) => nodeMatchesShapeFilter(spec, "many"));
    case "any-artifact":
      return nodes.filter(nodeMatchesAnyArtifact);
    case "area": {
      const slugs = new Set(filter.taskSlugs ?? []);
      return nodes.filter((spec) =>
        spec.task_slugs.some((slug) => slugs.has(slug)),
      );
    }
    case "input-nodes":
      return nodes.filter((spec) => spec.inputs.length === 0);
  }
}

export function sortCatalogNodes(nodes: readonly NodeSpec[]): NodeSpec[] {
  return nodes.slice().sort((left, right) => {
    const byTitle = left.title.localeCompare(right.title);
    if (byTitle !== 0) return byTitle;
    const byOperator = left.operator_id.localeCompare(right.operator_id);
    if (byOperator !== 0) return byOperator;
    return left.operator_version - right.operator_version;
  });
}

export function nodeCatalogSearchText(
  spec: NodeSpec,
  registry: NodeRegistry,
): string {
  const plugin = catalogPlugin(registry, spec.plugin_slug);
  const fields = schemaFields(spec.config_schema);
  return [
    spec.title,
    spec.operator_id,
    spec.description,
    spec.plugin_slug,
    plugin.title,
    plugin.entry_kind,
    plugin.origin,
    ...registry.packs
      .filter((pack) => spec.pack_slugs.includes(pack.slug))
      .map((pack) => pack.title),
    ...spec.inputs.flatMap((port) => portSearchTerms(port, registry)),
    ...spec.outputs.flatMap((port) => portSearchTerms(port, registry)),
    ...fields.flatMap((field) => [
      field.name,
      field.title,
      field.description ?? "",
      ...(field.enumValues?.map(String) ?? []),
    ]),
  ]
    .join(" ")
    .toLowerCase();
}

function portSearchTerms(port: Port, registry: NodeRegistry): string[] {
  const artifactType = portArtifactType(port);
  return [
    port.name,
    port.title ?? "",
    port.description ?? "",
    artifactType ? artifactTitle(registry, artifactType) : "any artifact",
    artifactType?.id ?? "any artifact generic",
    portArtifactTypeVariable(port) ?? "",
    port.instance_plugs ? "collect ordered input plugs" : "",
    ...(port.accepted_shapes ?? []).map((shape) =>
      shape === "many" ? "sequence" : "single",
    ),
  ];
}

function searchTerms(query: string): string[] {
  return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** Every word of the query appears somewhere the node is described. */
export function searchCatalogNodes(
  nodes: readonly NodeSpec[],
  query: string,
  registry: NodeRegistry,
): readonly NodeSpec[] {
  const terms = searchTerms(query);
  if (terms.length === 0) return nodes;
  return nodes.filter((spec) => {
    const text = nodeCatalogSearchText(spec, registry);
    return terms.every((term) => text.includes(term));
  });
}

/** Babel here cannot compile Unicode property escapes, so this is spelled out. */
const TITLE_WORD_SEPARATOR = /[\s\-_.,:;/\\()[\]{}"'`+*&|<>]+/;

/**
 * How well a node's title answers the query; lower is better. A node is found
 * by anything it declares, but the ones named for the query come first:
 * "add" puts Add integers above every node that merely mentions adding.
 */
export function catalogSearchRank(spec: NodeSpec, query: string): number {
  const phrase = query.trim().toLowerCase();
  const title = spec.title.toLowerCase();
  if (title === phrase) return 0;
  if (title.startsWith(phrase)) return 1;
  // Spaces and punctuation separate words; letters of any script do not.
  const words = title.split(TITLE_WORD_SEPARATOR);
  if (words.some((word) => word.startsWith(phrase))) return 2;
  if (title.includes(phrase)) return 3;
  const terms = searchTerms(query);
  const inTitle = terms.filter((term) =>
    words.some((word) => word.startsWith(term)),
  ).length;
  if (inTitle === terms.length) return 4;
  if (inTitle > 0) return 5;
  if (spec.operator_id.toLowerCase().includes(phrase)) return 6;
  return 7;
}

/**
 * How directly a candidate's best connection meets the dropped port; lower is
 * better. A node that produces (or takes) the exact type outranks one that
 * reaches it through a field projection, and both outrank one that only gets
 * there through a canonical conversion, so `Count items` (integer → text)
 * never tops a text port's list.
 */
export function contextualCandidateRank(
  candidate: ContextualCandidate,
): number {
  let best = 2;
  for (const { route } of candidate.choices) {
    const rank =
      route.conversionPath.length > 0 ? 2 : route.kind === "exact" ? 0 : 1;
    if (rank < best) best = rank;
  }
  return best;
}

/**
 * Discovery's list order: the search's own order first (title order, or how
 * well each title answers the query), then direct matches ahead of converted
 * ones among nodes the query ranks the same.
 */
export function rankContextualMatches(
  found: readonly NodeSpec[],
  candidates: ReadonlyMap<string, ContextualCandidate>,
  query: string,
): NodeSpec[] {
  const searching = searchTerms(query).length > 0;
  return found
    .map((spec, index) => {
      const candidate = candidates.get(catalogNodeKey(spec));
      return {
        spec,
        index,
        search: searching ? catalogSearchRank(spec, query) : 0,
        route: candidate ? contextualCandidateRank(candidate) : 2,
      };
    })
    .sort(
      (left, right) =>
        left.search - right.search ||
        left.route - right.route ||
        left.index - right.index,
    )
    .map(({ spec }) => spec);
}

export function filterAndSearchCatalogNodes(
  nodes: readonly NodeSpec[],
  filters: readonly CatalogFilter[],
  query: string,
  registry: NodeRegistry,
): readonly NodeSpec[] {
  const filtered = filters.reduce(
    (acc, filter) =>
      filter.kind === "all" ? acc : catalogNodesForFilter(acc, filter),
    nodes,
  );
  const found = sortCatalogNodes(searchCatalogNodes(filtered, query, registry));
  if (searchTerms(query).length === 0) return found;
  // A stable sort keeps title order among nodes that rank the same.
  return found
    .map((spec) => ({ spec, rank: catalogSearchRank(spec, query) }))
    .sort((left, right) => left.rank - right.rank)
    .map(({ spec }) => spec);
}

/** Recheck stale picker or drag selections against the current authoring rules. */
export function isCatalogNode(spec: NodeSpec): boolean {
  return (
    spec.catalog_visible !== false && !isLegacyGraphBoundary(spec.operator_id)
  );
}

/**
 * The catalog listings a picker may place.
 *
 * `activeGraphId` is retained for existing call sites: hiding the graph being
 * edited was a Module concern, and Modules are gone (ADR 0020).
 */
export function catalogNodeSpecs(
  registry: NodeRegistry,
  _activeGraphId?: string | null,
): readonly NodeSpec[] {
  return registry.nodes.filter(isCatalogNode);
}

export interface CatalogNodeGroup {
  key: string;
  title: string | null;
  nodes: readonly NodeSpec[];
}

/**
 * A Task's members in the Task's own order: its listed nodes as it lists
 * them, then anything else filed under it (a sibling Graph's call), then its
 * engines by title.
 */
function taskMembers(
  task: CatalogTask,
  nodes: readonly NodeSpec[],
): { operators: NodeSpec[]; engines: NodeSpec[] } {
  const members = nodes.filter((spec) => spec.task_slugs.includes(task.slug));
  const rank = (spec: NodeSpec) => {
    const index = task.operator_ids.indexOf(spec.operator_id);
    return index === -1 ? task.operator_ids.length : index;
  };
  const operators = members
    .filter((spec) => spec.role !== "provider")
    .sort((left, right) => rank(left) - rank(right));
  const engines = sortCatalogNodes(
    members.filter((spec) => spec.role === "provider"),
  );
  return { operators, engines };
}

/**
 * Shared display order for the full picker and the canvas menu: one group per
 * Task, its engines in a group of their own after it. A node two Tasks share
 * is listed under the first, so a keyboard list never holds it twice.
 */
export function groupCatalogNodes(
  nodes: readonly NodeSpec[],
  tasks: readonly CatalogTask[],
): CatalogNodeGroup[] {
  const groups: CatalogNodeGroup[] = [];
  const calls = nodes.filter(isProjectGraphCallSpec);
  let remaining = nodes.filter((spec) => !isProjectGraphCallSpec(spec));

  function addGroup(
    key: string,
    title: string | null,
    operators: readonly NodeSpec[],
    engines: readonly NodeSpec[],
  ) {
    if (operators.length) groups.push({ key, title, nodes: operators });
    if (engines.length) {
      groups.push({
        key: `${key}-engines`,
        title: "Engines",
        nodes: engines,
      });
    }
  }

  for (const task of tasks) {
    const { operators, engines } = taskMembers(task, remaining);
    addGroup(`task:${task.slug}`, task.title, operators, engines);
    const placed = new Set([...operators, ...engines].map(catalogNodeKey));
    remaining = remaining.filter((spec) => !placed.has(catalogNodeKey(spec)));
  }
  addGroup(
    "results",
    null,
    remaining.filter((spec) => spec.role !== "provider"),
    remaining.filter((spec) => spec.role === "provider"),
  );
  if (calls.length) {
    groups.push({
      key: "project-graphs",
      title: "Project graphs",
      nodes: calls,
    });
  }
  return groups;
}

export interface CatalogTaskGroup {
  readonly task: CatalogTask;
  readonly operators: readonly NodeSpec[];
  readonly engines: readonly NodeSpec[];
}

export interface CatalogAreaGroup {
  readonly area: CatalogArea;
  readonly tasks: readonly CatalogTaskGroup[];
}

/**
 * The Nodes tab's tree: area, then Task, then the Task's nodes and engines.
 * Unlike the picker's flat list, a node two Tasks share shows under both,
 * because each Task is read on its own. Empty Tasks and areas are left out.
 */
export function catalogTaskTree(
  registry: NodeRegistry,
  nodes: readonly NodeSpec[],
): CatalogAreaGroup[] {
  const tasks = visibleCatalogTasks(registry);
  return registry.areas.flatMap((area): CatalogAreaGroup[] => {
    const groups = tasks
      .filter((task) => task.area === area.slug)
      .map((task) => ({ task, ...taskMembers(task, nodes) }))
      .filter((group) => group.operators.length + group.engines.length > 0);
    return groups.length ? [{ area, tasks: groups }] : [];
  });
}

/** Compact purpose-oriented port summary for result rows. */
export function catalogNodePortSummary(
  spec: NodeSpec,
  registry: NodeRegistry,
): string {
  const inputLabels = spec.inputs.map((port) => portLabel(port, registry));
  const outputLabels = spec.outputs.map((port) => portLabel(port, registry));
  const inputs =
    inputLabels.length === 0
      ? "—"
      : inputLabels.length <= 2
        ? inputLabels.join(", ")
        : `${inputLabels.slice(0, 2).join(", ")} +${inputLabels.length - 2}`;
  const outputs =
    outputLabels.length === 0
      ? "—"
      : outputLabels.length <= 2
        ? outputLabels.join(", ")
        : `${outputLabels.slice(0, 2).join(", ")} +${outputLabels.length - 2}`;
  return `${inputs} → ${outputs}`;
}

function portLabel(port: Port, registry: NodeRegistry): string {
  const artifactType = portArtifactType(port);
  if (!artifactType) return "Any";
  return artifactTitle(registry, artifactType);
}

export function catalogNodeProviderLabel(
  spec: NodeSpec,
  registry: NodeRegistry,
): string {
  const plugin = catalogPlugin(registry, spec.plugin_slug);
  if (plugin.origin === "builtin") return plugin.title || "Built-in";
  return plugin.title || "Plugin";
}

function shapesAreCompatible(source: Port, target: Port): boolean {
  const acceptedShapes = acceptedPortShapes(target);
  return (
    acceptedShapes.includes(source.shape) ||
    (!portHasInstancePlugs(target) &&
      source.shape === "many" &&
      acceptedShapes.includes("one"))
  );
}

function collectionModeForPorts(
  source: Port,
  target: Port,
): "direct" | "map" | null {
  const acceptedShapes = acceptedPortShapes(target);
  if (acceptedShapes.includes(source.shape)) return "direct";
  if (
    !portHasInstancePlugs(target) &&
    source.shape === "many" &&
    acceptedShapes.includes("one")
  ) {
    return "map";
  }
  return null;
}

const DISCOVERY_INSTANCE_PLUG_ID = "discovery-instance-plug";

/**
 * Downstream nodes with at least one valid typed route from an exact source
 * output port. Uses existing connection route calculation.
 */
export function downstreamCandidatesFromOutput(options: {
  sourcePort: Port & { readonly direction: "output" };
  sourceMeta: PortMeta;
  sourceFeed?: HandleFeedIntent | null;
  registry: NodeRegistry;
  nodes: readonly NodeSpec[];
  artifactTypes?: readonly ArtifactTypeSpec[];
  includeProjections?: boolean;
}): ContextualCandidate[] {
  const {
    sourcePort,
    sourceMeta,
    sourceFeed = null,
    registry,
    nodes,
    includeProjections = true,
  } = options;
  const artifactTypes = options.artifactTypes ?? registry.artifact_types;
  const conversions = registry.artifact_conversions;
  const candidates: ContextualCandidate[] = [];

  for (const spec of sortCatalogNodes(nodes.filter(isCatalogNode))) {
    const choices: ContextualRouteChoice[] = [];

    for (const input of spec.inputs) {
      if (input.direction !== "input") continue;
      if (!shapesAreCompatible(sourcePort, input)) continue;

      const collectionMode = collectionModeForPorts(sourcePort, input);
      if (!collectionMode) continue;

      const usesInstancePlug = portHasInstancePlugs(input);
      // Optional instance-plug inputs get no initial plug on a newly created node.
      if (usesInstancePlug && !input.required) continue;

      const allRoutes = connectionRoutesForPorts(
        sourceMeta,
        portMetaForPort(
          input,
          input.shape,
          usesInstancePlug ? DISCOVERY_INSTANCE_PLUG_ID : undefined,
        ),
        artifactTypes,
        conversions,
        { includeProjections },
      );
      const routes = routesForHandleFeed(allRoutes, sourceFeed ?? undefined);
      for (const route of routes) {
        choices.push({
          candidatePort: input as Port & { readonly direction: "input" },
          route,
          collectionMode,
          usesInstancePlug,
        });
      }
    }

    if (choices.length) {
      candidates.push({ spec, choices });
    }
  }

  return candidates;
}

/**
 * Upstream nodes with at least one valid typed route into an exact input
 * port. Mirrors {@link downstreamCandidatesFromOutput} for the reverse
 * direction: drag from an input port and drop on the canvas.
 */
export function upstreamCandidatesFromInput(options: {
  targetPort: Port & { readonly direction: "input" };
  targetMeta: PortMeta;
  registry: NodeRegistry;
  nodes: readonly NodeSpec[];
}): ContextualCandidate[] {
  const { targetPort, targetMeta, registry, nodes } = options;
  const artifactTypes = registry.artifact_types;
  const conversions = registry.artifact_conversions;
  const candidates: ContextualCandidate[] = [];

  for (const spec of sortCatalogNodes(nodes.filter(isCatalogNode))) {
    const choices: ContextualRouteChoice[] = [];

    for (const output of spec.outputs) {
      if (output.direction !== "output") continue;
      if (!shapesAreCompatible(output, targetPort)) continue;

      const collectionMode = collectionModeForPorts(output, targetPort);
      if (!collectionMode) continue;

      const allRoutes = connectionRoutesForPorts(
        portMetaForPort(output),
        targetMeta,
        artifactTypes,
        conversions,
      );
      for (const route of allRoutes) {
        choices.push({
          candidatePort: output as Port & { readonly direction: "output" },
          route,
          collectionMode,
          usesInstancePlug: false,
        });
      }
    }

    if (choices.length) {
      candidates.push({ spec, choices });
    }
  }

  return candidates;
}

export function nodesCompatibleWithPort(
  nodes: readonly NodeSpec[],
  compatibility: {
    direction: "upstream" | "downstream";
    port: Port;
  },
  registry: NodeRegistry,
): readonly NodeSpec[] {
  return nodes.filter((spec) => {
    if (compatibility.direction === "upstream") {
      return spec.outputs.some((output) =>
        portsCanConnect(output, compatibility.port, registry),
      );
    }
    return spec.inputs.some((input) =>
      portsCanConnect(compatibility.port, input, registry),
    );
  });
}

function portsCanConnect(
  source: Port,
  target: Port,
  registry: NodeRegistry,
): boolean {
  if (!shapesAreCompatible(source, target)) return false;
  if (portHasInstancePlugs(target) && !target.required) return false;
  const plugId = portHasInstancePlugs(target) ? "discovery-plug" : undefined;
  return (
    connectionRoutesForPorts(
      portMetaForPort(source),
      portMetaForPort(target, target.shape, plugId),
      registry.artifact_types,
      registry.artifact_conversions,
    ).length > 0
  );
}
