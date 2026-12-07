import type { AuthoredGraphDocument } from "@/features/workbench/authoring/graph-document";
import { defaultNodeConfig } from "@/features/workbench/authoring/types";
import {
  EXTRACT_STRUCTURED_OPERATOR_ID,
  askAModelRegistry,
} from "../ask-a-model-registry";

const spec = askAModelRegistry.nodes.find(
  (node) => node.operator_id === EXTRACT_STRUCTURED_OPERATOR_ID,
);
if (!spec) {
  throw new Error("The recorded registry is missing Extract structured data");
}

export const EXTRACT_STRUCTURED_FIXTURE = "extract-structured@1";
export const EXTRACT_STRUCTURED_CARD_ID = "extract-structured";

/** @deprecated Use {@link EXTRACT_STRUCTURED_FIXTURE}. */
export const ASK_A_MODEL_FIXTURE = EXTRACT_STRUCTURED_FIXTURE;
/** @deprecated Use {@link EXTRACT_STRUCTURED_CARD_ID}. */
export const ASK_A_MODEL_CARD_ID = EXTRACT_STRUCTURED_CARD_ID;

export const askAModelDocument: AuthoredGraphDocument = {
  name: "Extract structured data",
  nodes: [
    {
      id: EXTRACT_STRUCTURED_CARD_ID,
      kind: "builtin",
      operator_id: spec.operator_id,
      operator_version: spec.operator_version,
      position: { x: 0, y: 0 },
      layout: null,
      config: defaultNodeConfig(spec),
      input_plugs: [],
      artifact_type_bindings: [],
    },
  ],
  edges: [],
  origins: [],
  agents: [],
};

export const extractStructuredDocument = askAModelDocument;
