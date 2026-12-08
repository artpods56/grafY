import type { SavedGraphOrigin } from "@/lib/api";
import { t } from "@/lib/i18n";

import {
  artifactCardValue,
  cardArtifactRefs,
  originBelongsToCard,
  type ArtifactCardValue,
} from "../../../artifacts/artifact-card";
import { changeOriginCardReferences } from "../../../artifacts/origin-card-commands";
import type { GraphCommand } from "../../../authoring/graph-document";

/**
 * **Remove from the list** (§9.5): a failed page of a mapped step comes off
 * the list card that feeds it and off the origin that carries it, together.
 * Pure. With the item memo an ordinary step re-reads nothing; only an
 * `index_sensitive` operator (the `eval.*` steps) runs the later pages again,
 * so only its confirm names that range.
 */

/** The operators whose memo key includes the item's place (B4c). */
export function isIndexSensitive(operatorId: string): boolean {
  return operatorId.startsWith("eval.");
}

export interface RemoveFromListInput {
  readonly nodeId: string;
  readonly operatorId: string;
  /** The failed page, 0-based. */
  readonly itemIndex: number;
  readonly origins: readonly SavedGraphOrigin[];
  /** The canvas's artifact cards and what each holds. */
  readonly cards: readonly {
    readonly id: string;
    readonly artifactRef: ArtifactCardValue | null;
  }[];
}

export interface RemoveFromListPlan {
  /** The page as a person counts it (1-based). */
  readonly page: number;
  readonly total: number;
  /**
   * The list card that holds the page. Its new value goes through the card
   * command that rewrites the origins it feeds in the same step.
   */
  readonly cardId: string | null;
  readonly cardValue: ArtifactCardValue | null;
  /** Used when no card holds the list: the origin alone changes. */
  readonly originCommands: readonly GraphCommand[];
  /** The pages that run again (index-sensitive steps only), 1-based. */
  readonly rerun: { readonly from: number; readonly to: number } | null;
}

/**
 * The plan, or null when the step's list is not one a person put on the
 * canvas (a list another step makes cannot be edited here).
 */
export function planRemoveFromList({
  nodeId,
  operatorId,
  itemIndex,
  origins,
  cards,
}: RemoveFromListInput): RemoveFromListPlan | null {
  const origin = origins.find(
    (candidate) =>
      candidate.to_node === nodeId &&
      candidate.collection_mode === "map" &&
      "item_refs" in candidate.value &&
      itemIndex >= 0 &&
      itemIndex < candidate.value.item_refs.length,
  );
  if (!origin || !("item_refs" in origin.value)) return null;
  const refs = origin.value.item_refs;
  const ref = refs[itemIndex];
  if (!ref) return null;
  const total = refs.length;
  const page = itemIndex + 1;
  const rerun =
    isIndexSensitive(operatorId) && page < total
      ? { from: page + 1, to: total }
      : null;

  const owners = origin.source_card_ids;
  const ownerId = owners ? (owners[itemIndex] ?? null) : null;
  const card = owners
    ? cards.find((candidate) => candidate.id === ownerId)
    : cards.find((candidate) =>
        originBelongsToCard(origin, candidate.id, candidate.artifactRef),
      );

  if (card?.artifactRef) {
    const cardRefs = cardArtifactRefs(card.artifactRef);
    // The card's contributions sit in the origin in the card's own order.
    const at = owners
      ? owners.slice(0, itemIndex).filter((owner) => owner === card.id).length
      : cardRefs.findIndex((held) => held.artifact_id === ref.artifact_id);
    if (at >= 0 && cardRefs[at]?.artifact_id === ref.artifact_id) {
      const remaining = cardRefs.filter((_, index) => index !== at);
      const cardValue = artifactCardValue(
        remaining,
        remaining.length > 1 ? card.artifactRef : null,
      );
      return {
        page,
        total,
        cardId: card.id,
        cardValue,
        originCommands: changeOriginCardReferences(
          origin,
          new Set([card.id]),
          cardValue,
        ),
        rerun,
      };
    }
  }

  const remaining = refs.filter((_, index) => index !== itemIndex);
  const value = artifactCardValue(remaining, origin.value);
  return {
    page,
    total,
    cardId: null,
    cardValue: null,
    originCommands: value
      ? [
          {
            kind: "update_origin",
            origin_id: origin.id,
            update: {
              value,
              ...(owners
                ? {
                    source_card_ids: owners.filter(
                      (_, index) => index !== itemIndex,
                    ),
                  }
                : {}),
            },
          },
        ]
      : [{ kind: "remove_origins", origin_ids: [origin.id] }],
    rerun,
  };
}

/** The confirm's words: the range sentence only for an index-sensitive step. */
export function removeFromListConfirm(
  plan: RemoveFromListPlan,
  step: string,
): { readonly title: string; readonly body: string } {
  const body = t("steps.remove.body", { step, page: plan.page });
  const rerun = plan.rerun
    ? plan.rerun.from === plan.rerun.to
      ? t("steps.remove.rerunOne", { from: plan.rerun.from })
      : t("steps.remove.rerun", plan.rerun)
    : null;
  return {
    title: t("steps.remove.title", { page: plan.page }),
    body: rerun ? `${body} ${rerun}` : body,
  };
}
