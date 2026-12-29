import type { CanvasOrigin } from "@/lib/api";
import {
  artifactCardValue,
  cardArtifactRefs,
  type ArtifactCardValue,
} from "./artifact-card";
import type { GraphCommand } from "../authoring/graph-document";

/** Replace just these cards' contributions, preserving other copies and their order. */
export function changeOriginCardReferences(
  origin: CanvasOrigin,
  cardIds: ReadonlySet<string>,
  replacement: ArtifactCardValue | null = null,
): GraphCommand[] {
  const owners = origin.source_card_ids;
  const replacementRefs = cardArtifactRefs(replacement);
  const replacedWithSingle =
    replacement !== null && !("item_refs" in replacement);
  if (owners == null) {
    const value = artifactCardValue(
      replacementRefs,
      replacedWithSingle && replacementRefs.length === 1 ? null : origin.value,
    );
    return value
      ? [{ kind: "update_origin", origin_id: origin.id, update: { value } }]
      : [{ kind: "remove_origins", origin_ids: [origin.id] }];
  }
  const refs = cardArtifactRefs(origin.value);
  const nextRefs: typeof refs = [];
  const nextOwners: (string | null)[] = [];
  let replaced = false;
  for (const [index, owner] of owners.entries()) {
    if (owner !== null && cardIds.has(owner)) {
      if (!replaced) {
        nextRefs.push(...replacementRefs);
        nextOwners.push(...replacementRefs.map(() => owner));
        replaced = true;
      }
    } else {
      const ref = refs[index];
      if (ref) {
        nextRefs.push(ref);
        nextOwners.push(owner);
      }
    }
  }
  if (!replaced) return [];
  const value = artifactCardValue(
    nextRefs,
    replacedWithSingle && nextRefs.length === 1 ? null : origin.value,
  );
  return value
    ? [
        {
          kind: "update_origin",
          origin_id: origin.id,
          update: { value, source_card_ids: nextOwners },
        },
      ]
    : [{ kind: "remove_origins", origin_ids: [origin.id] }];
}

/** A single pipe may carry several slots, including cardless contributions.
 * Keep the remaining sequence's identity, order, metadata and owner alignment. */
export function removeOriginSlots(
  origin: CanvasOrigin,
  removed: ReadonlySet<number>,
): GraphCommand[] {
  const prior = origin.value;
  if ("item_refs" in prior) {
    const item_refs = prior.item_refs.filter((_, index) => !removed.has(index));
    if (item_refs.length) {
      const owners = origin.source_card_ids;
      return [
        {
          kind: "update_origin",
          origin_id: origin.id,
          update: {
            value: { ...prior, item_refs },
            ...(owners
              ? {
                  source_card_ids: owners.filter(
                    (_, index) => !removed.has(index),
                  ),
                }
              : {}),
          },
        },
      ];
    }
  }
  return [{ kind: "remove_origins", origin_ids: [origin.id] }];
}
