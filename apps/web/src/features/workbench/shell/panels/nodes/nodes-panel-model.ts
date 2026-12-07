import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";

import {
  catalogNodeKey,
  catalogNodeSpecs,
  catalogTaskTree,
  searchCatalogNodes,
  type CatalogAreaGroup,
  type CatalogTaskGroup,
} from "../../../authoring/node-catalog";

export interface NodesPanelModel {
  readonly areas: readonly CatalogAreaGroup[];
  /** Distinct nodes shown, counting a node two Tasks share once. */
  readonly shown: number;
  /** Distinct nodes the tab offers with no search. */
  readonly total: number;
}

function distinctCount(areas: readonly CatalogAreaGroup[]): number {
  const keys = new Set<string>();
  for (const area of areas) {
    for (const group of area.tasks) {
      for (const spec of [...group.operators, ...group.engines]) {
        keys.add(catalogNodeKey(spec));
      }
    }
  }
  return keys.size;
}

function taskMatches(group: CatalogTaskGroup, terms: readonly string[]) {
  const text = `${group.task.title} ${group.task.description}`.toLowerCase();
  return terms.every((term) => text.includes(term));
}

/**
 * The Nodes tab: every Task this Workspace offers, by area. A search keeps a
 * whole Task when the Task itself answers it ("ocr", "map"), and otherwise
 * only the nodes that do, so a person can search for what they want to do as
 * well as for a node's name.
 */
export function nodesPanelModel(
  registry: NodeRegistry,
  query: string,
): NodesPanelModel {
  const nodes = catalogNodeSpecs(registry);
  const all = catalogTaskTree(registry, nodes);
  const total = distinctCount(all);
  const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return { areas: all, shown: total, total };

  const found = new Set(
    searchCatalogNodes(nodes, query, registry).map(catalogNodeKey),
  );
  const keep = (spec: NodeSpec) => found.has(catalogNodeKey(spec));
  const areas = all.flatMap((area): CatalogAreaGroup[] => {
    const tasks = area.tasks.flatMap((group): CatalogTaskGroup[] => {
      if (taskMatches(group, terms)) return [group];
      const operators = group.operators.filter(keep);
      const engines = group.engines.filter(keep);
      return operators.length + engines.length > 0
        ? [{ task: group.task, operators, engines }]
        : [];
    });
    return tasks.length ? [{ area: area.area, tasks }] : [];
  });
  return { areas, shown: distinctCount(areas), total };
}

/** The artifact ports a row shows; service and config ports are wiring. */
export function rowPorts(spec: NodeSpec): {
  readonly inputs: readonly Port[];
  readonly outputs: readonly Port[];
} {
  return {
    inputs: spec.inputs.filter((port) => port.kind === "artifact"),
    outputs: spec.outputs.filter((port) => port.kind === "artifact"),
  };
}

/** The engines a node can run on: providers of any contract it takes. */
export function enginesFor(
  spec: NodeSpec,
  registry: NodeRegistry,
): readonly NodeSpec[] {
  const wanted = new Set(
    spec.inputs.flatMap((port) =>
      port.kind === "service"
        ? (port.service_contracts ?? []).map(
            (key) => `${key.id}@${key.version}`,
          )
        : [],
    ),
  );
  if (wanted.size === 0) return [];
  return catalogNodeSpecs(registry).filter(
    (candidate) =>
      candidate.role === "provider" &&
      candidate.outputs.some((port) =>
        (port.service_contracts ?? []).some((key) =>
          wanted.has(`${key.id}@${key.version}`),
        ),
      ),
  );
}
