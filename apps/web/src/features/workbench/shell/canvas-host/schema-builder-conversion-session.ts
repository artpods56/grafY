import type { ArtifactRef } from "@/lib/api";

import type { AuthoredGraphOrigin } from "../../authoring/graph-document";
import type { SchemaBuilderConversion } from "../../authoring/schema-builder-conversion";
import type { CanvasPlacementTarget } from "../initiatingGraphPlacement";

export type ConversionRequest = {
  id: string;
  cardId: string;
  artifact: ArtifactRef;
  workspaceId: string;
  target: CanvasPlacementTarget;
};

export type ConversionEffect = {
  request: ConversionRequest;
  plan: SchemaBuilderConversion;
  origins: readonly AuthoredGraphOrigin[];
};

export type ConversionSession =
  | { kind: "idle" }
  | { kind: "review"; request: ConversionRequest; error: string | null }
  | { kind: "converting"; request: ConversionRequest };

type ConversionAction =
  | { type: "open"; request: ConversionRequest }
  | { type: "close" }
  | {
      type: "convert";
      plan: SchemaBuilderConversion;
      origins: readonly AuthoredGraphOrigin[];
    }
  | { type: "converted"; requestId: string }
  | { type: "failed"; requestId: string; error: string };

export const INITIAL_CONVERSION_SESSION: ConversionSession = { kind: "idle" };

export function reduceConversionSession(
  state: ConversionSession,
  action: ConversionAction,
  exec: (effect: ConversionEffect) => void,
): ConversionSession {
  switch (action.type) {
    case "open":
      return state.kind === "converting"
        ? state
        : { kind: "review", request: action.request, error: null };
    case "close":
      return state.kind === "converting" ? state : INITIAL_CONVERSION_SESSION;
    case "convert":
      if (state.kind !== "review" || action.plan.blockers.length) return state;
      exec({
        request: state.request,
        plan: action.plan,
        origins: action.origins,
      });
      return { kind: "converting", request: state.request };
    case "converted":
      return state.kind === "converting" &&
        state.request.id === action.requestId
        ? INITIAL_CONVERSION_SESSION
        : state;
    case "failed":
      return state.kind === "converting" &&
        state.request.id === action.requestId
        ? { kind: "review", request: state.request, error: action.error }
        : state;
  }
}
