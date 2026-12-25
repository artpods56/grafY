import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphEdge,
  type AuthoredGraphNode,
} from "@/features/workbench/authoring/graph-document";
import { defaultNodeConfig } from "@/features/workbench/authoring/types";
import { CELL_SIZE } from "@/features/workbench/cell-canvas/cell-model";
import { nodeFixtureRegistry } from "./canvas-nodes";

export const BRANCHES_FIXTURE = "branches@1";

export const BRANCH_NODE_IDS = {
  text: "shared-text",
  contactSchema: "contact-schema",
  companySchema: "company-schema",
  contactExtract: "contact-extract",
  companyExtract: "company-extract",
} as const;

function fixtureNode(
  id: string,
  operator: string,
  col: number,
  row: number,
  config: Record<string, unknown> = {},
): AuthoredGraphNode {
  const spec = nodeFixtureRegistry.nodes.find(
    (node) => node.operator_id === operator,
  );
  if (!spec) throw new Error(`Missing catalog fixture for ${operator}`);
  return {
    id,
    kind: "builtin",
    operator_id: spec.operator_id,
    operator_version: spec.operator_version,
    position: { x: col * CELL_SIZE, y: row * CELL_SIZE },
    layout: null,
    config: { ...defaultNodeConfig(spec), ...config },
    input_plugs: [],
    artifact_type_bindings: [],
    refresh_generation: 0,
  };
}

function edge(
  id: string,
  fromNode: string,
  toNode: string,
  port = "text",
): AuthoredGraphEdge {
  return {
    id,
    from_node: fromNode,
    from_port: port,
    to_node: toNode,
    to_port: port,
    to_plug: null,
    enabled: true,
    collection_mode: "direct",
    projection: null,
    conversion_path: [],
    route_offset: null,
  };
}

function field(name: string, description: string, required = false) {
  return {
    id: name,
    name,
    kind: "string" as const,
    required,
    description,
    item_kind: null,
  };
}

const contactSchema = {
  title: "Contact",
  description: "A person mentioned in the shared notes.",
  additional_properties: false,
  fields: [field("name", "Full name", true), field("email", "Email address")],
};

const companySchema = {
  title: "Company",
  description: "An organisation mentioned in the shared notes.",
  additional_properties: false,
  fields: [
    field("name", "Company name", true),
    field("industry", "Industry or sector"),
  ],
};

/**
 * Two extraction branches share one text source. The Schema Builders sit in
 * the middle column as obstacles for around-card routing cases; the six-cell
 * gutters leave room for the router's tracks and stubs.
 */
export const branchesDocument: AuthoredGraphDocument = {
  ...emptyCanvasDocument(),
  name: "Parallel structured extraction",
  nodes: [
    fixtureNode(BRANCH_NODE_IDS.text, "text.input", 0, 10, {
      text: "Zorblat Quux (zorblat.quux@example.invalid) founded the Fictional Widget Organization in 2042. It builds imaginary computing machines.",
    }),
    fixtureNode(
      BRANCH_NODE_IDS.contactSchema,
      "schema.builder",
      18,
      0,
      contactSchema,
    ),
    fixtureNode(
      BRANCH_NODE_IDS.companySchema,
      "schema.builder",
      18,
      24,
      companySchema,
    ),
    fixtureNode(BRANCH_NODE_IDS.contactExtract, "extract.structured", 36, 4, {
      instructions: "Extract the contact details from the shared notes.",
    }),
    fixtureNode(BRANCH_NODE_IDS.companyExtract, "extract.structured", 36, 26, {
      instructions: "Extract the company details from the shared notes.",
    }),
  ],
  edges: [
    edge(
      "shared-text-to-contact",
      BRANCH_NODE_IDS.text,
      BRANCH_NODE_IDS.contactExtract,
    ),
    edge(
      "shared-text-to-company",
      BRANCH_NODE_IDS.text,
      BRANCH_NODE_IDS.companyExtract,
    ),
    edge(
      "contact-schema-to-extract",
      BRANCH_NODE_IDS.contactSchema,
      BRANCH_NODE_IDS.contactExtract,
      "json_schema",
    ),
    edge(
      "company-schema-to-extract",
      BRANCH_NODE_IDS.companySchema,
      BRANCH_NODE_IDS.companyExtract,
      "json_schema",
    ),
  ],
};
