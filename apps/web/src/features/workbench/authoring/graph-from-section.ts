/**
 * "Reuse as a step": the Graph a named graph becomes. A canvas section is only
 * presentation, so calling it means copying its members into a definition of
 * their own. Wires that cross the frame are left behind, which leaves open in
 * the copy exactly the ports that stuck out of the frame (ADR 0040).
 *
 * No React, no DOM, no fetch.
 */
import type { GraphDefinition, SavedGraphDocument } from "@/lib/api";
import { t } from "@/lib/i18n";

import { emptyGraphPresentation } from "../artifacts/card-presentation";
import { nextPlaceLookupGraphName } from "./place-lookup-graph";

/** Rename caps a Graph name at 160 characters; a number suffix has to fit. */
const TITLE_BUDGET = 150;

export interface GraphFromSection {
  readonly name: string;
  readonly document: SavedGraphDocument;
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

  const title = section.title.trim() || t("graph.untitled");
  return {
    name: nextPlaceLookupGraphName(graphs, title.slice(0, TITLE_BUDGET).trim()),
    document: structuredClone({
      schema_version: source.schema_version,
      nodes,
      edges: source.edges.filter(
        (edge) => nodeIds.has(edge.from_node) && nodeIds.has(edge.to_node),
      ),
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
