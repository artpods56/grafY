/**
 * "Reuse as a step": the Graph a named graph becomes. A canvas section is only
 * presentation, so calling it means copying its members into a definition of
 * their own. Wires that cross the frame are left behind, and a port they fed is
 * open in the copy, so it is one of its inputs (ADR 0040). Two cannot be: a
 * list that steps inside the frame still partly feed, and a `config.*` setting.
 * Both are reported as warnings.
 *
 * No React, no DOM, no fetch.
 */
import type {
  GraphDefinition,
  SavedGraphDocument,
  SavedGraphEdge,
  SavedGraphNode,
  SavedGraphOrigin,
} from "@/lib/api";
import { t } from "@/lib/i18n";

import { emptyGraphPresentation } from "../artifacts/card-presentation";
import { configFieldOfPort } from "./config-input-ports";
import { nextPlaceLookupGraphName } from "./place-lookup-graph";

/** Rename caps a Graph name at 160 characters; a number suffix has to fit. */
const TITLE_BUDGET = 150;

export interface GraphFromSection {
  readonly name: string;
  readonly document: SavedGraphDocument;
  /** What the frame was fed that the new Graph cannot take as an input. */
  readonly warnings: readonly string[];
}

/** Drop the slots whose only connection stayed outside the frame. */
function withoutCutSlots(
  node: SavedGraphNode,
  cut: readonly SavedGraphEdge[],
  kept: readonly (SavedGraphEdge | SavedGraphOrigin)[],
): SavedGraphNode {
  const slotsOf = (feeds: readonly (SavedGraphEdge | SavedGraphOrigin)[]) =>
    new Set(
      feeds
        .filter((feed) => feed.to_node === node.id)
        .map((feed) => feed.to_plug),
    );
  const lost = slotsOf(cut);
  const held = slotsOf(kept);
  const plugs = node.input_plugs.filter(
    (plug) => !lost.has(plug.id) || held.has(plug.id),
  );
  if (plugs.length === node.input_plugs.length) return node;
  return { ...node, input_plugs: plugs };
}

/** `“a”, “b”`, each name once. */
function quoted(names: readonly string[]): string {
  return [...new Set(names)].map((name) => `“${name}”`).join(", ");
}

function sectionWarnings(
  cut: readonly SavedGraphEdge[],
  kept: readonly (SavedGraphEdge | SavedGraphOrigin)[],
): string[] {
  const fedInside = new Set(
    kept
      .filter((feed) => !("enabled" in feed) || feed.enabled !== false)
      .map((feed) => JSON.stringify([feed.to_node, feed.to_port])),
  );
  const settings: string[] = [];
  const lists: string[] = [];
  for (const edge of cut) {
    if (edge.enabled === false) continue;
    const setting = configFieldOfPort(edge.to_port);
    if (setting) {
      settings.push(setting);
    } else if (fedInside.has(JSON.stringify([edge.to_node, edge.to_port]))) {
      // Only a list takes a second connection.
      lists.push(edge.to_port);
    }
  }
  const warnings: string[] = [];
  if (lists.length > 0) {
    warnings.push(t("steps.graph.reusedPartList", { ports: quoted(lists) }));
  }
  if (settings.length > 0) {
    warnings.push(
      t("steps.graph.reusedSettings", { fields: quoted(settings) }),
    );
  }
  return warnings;
}

/**
 * The name and document of the new Graph, or `null` when the section is gone or
 * holds no step. Agents, saved Views, notes and provider keys stay behind.
 */
export function graphFromSection(
  graphs: readonly Pick<GraphDefinition, "id" | "name" | "document">[],
  graphId: string,
  sectionId: string,
): GraphFromSection | null {
  const source = graphs.find((graph) => graph.id === graphId)?.document;
  const presentation = source?.presentation;
  const section = presentation?.annotations.find(
    (annotation) =>
      annotation.id === sectionId && annotation.kind === "section",
  );
  if (!source || !presentation || !section) return null;

  const members = new Set(section.member_ids);
  const nodes = source.nodes.filter((node) => members.has(node.id));
  if (nodes.length === 0) return null;
  const nodeIds = new Set(nodes.map((node) => node.id));

  // A card fed from outside the frame would arrive with nothing to show.
  const fedFromOutside = new Set<string>();
  for (const link of presentation.links) {
    if (!nodeIds.has(link.source_node_id))
      fedFromOutside.add(link.target_card_id);
  }
  const cards = presentation.cards.filter(
    (card) => members.has(card.id) && !fedFromOutside.has(card.id),
  );
  const cardIds = new Set(cards.map((card) => card.id));

  const origins = source.origins
    .filter((origin) => nodeIds.has(origin.to_node))
    .map((origin) =>
      origin.source_card_ids
        ? {
            ...origin,
            source_card_ids: origin.source_card_ids.map((id) =>
              id !== null && cardIds.has(id) ? id : null,
            ),
          }
        : origin,
    );

  const edges = source.edges.filter(
    (edge) => nodeIds.has(edge.from_node) && nodeIds.has(edge.to_node),
  );
  const cut = source.edges.filter(
    (edge) => !nodeIds.has(edge.from_node) && nodeIds.has(edge.to_node),
  );
  const kept = [...edges, ...origins];

  const title = section.title.trim() || t("graph.untitled");
  return {
    name: nextPlaceLookupGraphName(graphs, title.slice(0, TITLE_BUDGET).trim()),
    warnings: sectionWarnings(cut, kept),
    document: structuredClone({
      schema_version: source.schema_version,
      nodes: nodes.map((node) => withoutCutSlots(node, cut, kept)),
      edges,
      origins,
      agents: [],
      presentation: {
        ...emptyGraphPresentation(),
        cards,
        links: presentation.links.filter(
          (link) =>
            nodeIds.has(link.source_node_id) &&
            cardIds.has(link.target_card_id),
        ),
        bindings: presentation.bindings.filter(
          (binding) =>
            cardIds.has(binding.source_card_id) &&
            cardIds.has(binding.target_card_id),
        ),
      },
    }),
  };
}
