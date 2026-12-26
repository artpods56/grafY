import type {
  ArtifactConversionSpec,
  ArtifactRef,
  ArtifactTypeKey,
  Port,
  CanvasOrigin,
} from "@/lib/api";

import {
  artifactCardValue,
  originBelongsToCard,
  type ArtifactCardValue,
} from "../../artifacts/artifact-card";
import {
  artifactDropCommands,
  type ArtifactDropPayload,
} from "../../artifacts/artifact-drop";
import type { GraphCommand } from "../../authoring/graph-document";
import type { MapTarget, WorkflowEdge } from "../../authoring/types";
import type { UseInStepHow } from "../dialogs/use-in-step-reducer";
import { portTakesList } from "../dialogs/use-in-step-reducer";

/**
 * Use {n} files in a step (§9.4): the one batch. One list card (a card whose
 * value is the sequence of the refs), the new step when one is asked for, and
 * one origin into the chosen input that names the card in `source_card_ids`,
 * with `collection_mode` from the port's shape (`map` for a port that reads
 * one item). Engines are never added (P8).
 */

export interface UseInStepCard {
  readonly id: string;
  readonly value: ArtifactCardValue | null;
}

export interface UseInStepPlanInput {
  /** The files the input will hold, in order (after "Add to it"). */
  readonly refs: readonly ArtifactRef[];
  readonly how: UseInStepHow;
  readonly nodeId: string;
  readonly port: Port;
  readonly targetSpec: MapTarget;
  readonly bindings: Readonly<Record<string, ArtifactTypeKey>>;
  /** The new step's `add_node`, when the step is new. */
  readonly addNode: GraphCommand | null;
  /** The card on this Graph the files came from, if any. */
  readonly sourceCardId: string | null;
  readonly cards: readonly UseInStepCard[];
  readonly origins: readonly CanvasOrigin[];
  readonly edges: readonly WorkflowEdge[];
  readonly conversions: readonly ArtifactConversionSpec[];
  /** The id a new list card takes. */
  readonly newCardId: string;
}

export interface UseInStepPlan {
  /** The list card: added, or an existing one given these refs. */
  readonly card: {
    readonly kind: "add" | "update";
    readonly id: string;
    readonly value: ArtifactCardValue;
  };
  readonly commands: readonly GraphCommand[];
}

/**
 * The list card the files land on: the card they came from when they replace
 * what the input holds, else the card that already feeds the input, else a
 * new one.
 */
function listCardFor(input: UseInStepPlanInput): UseInStepCard | null {
  const { cards, sourceCardId, how } = input;
  if (how === "replace" && sourceCardId) {
    const source = cards.find((card) => card.id === sourceCardId);
    if (source) return source;
  }
  const origin = input.origins.find(
    (candidate) =>
      candidate.to_node === input.nodeId &&
      candidate.to_port === input.port.name &&
      (candidate.to_plug ?? null) === null,
  );
  if (!origin) return null;
  const owners = cards.filter((card) =>
    originBelongsToCard(origin, card.id, card.value),
  );
  return owners.length === 1 ? (owners[0] ?? null) : null;
}

export function planUseInStep(input: UseInStepPlanInput): UseInStepPlan | null {
  const { refs, port } = input;
  if (refs.length === 0) return null;
  const existing = listCardFor(input);
  const cardValue = artifactCardValue(refs, existing?.value ?? null, {
    asSequence: refs.length > 1,
  });
  if (!cardValue) return null;
  const cardId = existing?.id ?? input.newCardId;
  // One file onto a port that reads one item is that item; anything else is
  // the list (a port that takes lists holds even one file as a list of one).
  const payload: ArtifactDropPayload =
    refs.length === 1 && !portTakesList(port) && "artifact_id" in cardValue
      ? { value: cardValue, shape: "one" }
      : {
          value:
            "item_refs" in cardValue
              ? cardValue
              : (artifactCardValue(refs, null, { asSequence: true }) ??
                cardValue),
          shape: "many",
        };
  const origin = artifactDropCommands(
    payload,
    { nodeId: input.nodeId, portName: port.name, plugId: null },
    port,
    input.bindings,
    {
      targetSpec: input.targetSpec,
      edges: input.edges,
      origins: input.origins,
      conversions: input.conversions,
    },
    cardId,
  );
  if (!origin) return null;
  return {
    card: { kind: existing ? "update" : "add", id: cardId, value: cardValue },
    commands: [...(input.addNode ? [input.addNode] : []), ...origin],
  };
}
