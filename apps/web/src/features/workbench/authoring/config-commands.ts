import type {
  AuthoredGraphDocument,
  AuthoredGraphNode,
  GraphCommand,
} from "./graph-document";
import {
  hasMalformedSchemaBuilderFieldType,
  readSchemaBuilderFields,
  schemaBuilderPlugsByField,
  schemaFieldConsumesInput,
  SCHEMA_BUILDER_INPUT_PORT,
  SCHEMA_BUILDER_OPERATOR_ID,
} from "./schema-builder";
import type { WorkflowNodeConfig } from "./types";
import { createUuid } from "./uuid";

type InputPlugs = AuthoredGraphNode["input_plugs"];

/**
 * A Schema Builder's plugs after its fields change: one for each field that
 * takes a connected format, in field order. A field keeps the plug it has, with
 * its wire; a field that starts taking a format uses a spare plug before it
 * gets a new one; a plug no field uses goes away.
 */
function schemaBuilderPlugs(
  document: AuthoredGraphDocument,
  node: AuthoredGraphNode,
  nextFields: unknown,
): InputPlugs {
  const own = node.input_plugs.filter(
    ({ port }) => port === SCHEMA_BUILDER_INPUT_PORT,
  );
  const connected = new Set(
    [...document.edges, ...document.origins]
      .filter((source) => source.to_node === node.id)
      .map((source) => source.to_plug),
  );
  const pairs = schemaBuilderPlugsByField(
    readSchemaBuilderFields(node.config?.fields),
    own,
    ({ id }) => connected.has(id),
    {
      plugId: ({ id }) => id,
      hasMalformedTypes: hasMalformedSchemaBuilderFieldType(
        node.config?.fields,
      ),
    },
  );
  const paired = new Set(pairs.values());
  const spare = own.filter((plug) => !paired.has(plug));
  const usedIds = new Set(own.map(({ id }) => id));
  const next = readSchemaBuilderFields(nextFields)
    .filter(schemaFieldConsumesInput)
    .map(({ id }) => {
      const plug = pairs.get(id) ?? spare.shift();
      if (plug) return plug;
      const freshId = usedIds.has(id) ? createUuid() : id;
      usedIds.add(freshId);
      return { id: freshId, port: SCHEMA_BUILDER_INPUT_PORT };
    });
  // Unpaired wired plugs (for example from ambiguous legacy reconciliation or a
  // malformed field whose type could not be read) stay attached until resolved.
  const retainedConnectedSpare = spare.filter(({ id }) => connected.has(id));
  return [
    ...node.input_plugs.filter(
      ({ port }) => port !== SCHEMA_BUILDER_INPUT_PORT,
    ),
    ...next,
    ...retainedConnectedSpare,
  ];
}

/** What a change of settings sends, from the card and from the View alike. */
export function configPatchCommands(
  document: AuthoredGraphDocument,
  nodeId: string,
  patch: WorkflowNodeConfig,
): GraphCommand[] {
  const node = document.nodes.find(({ id }) => id === nodeId);
  if (node?.operator_id === SCHEMA_BUILDER_OPERATOR_ID && "fields" in patch) {
    const inputPlugs = schemaBuilderPlugs(document, node, patch.fields);
    const unchanged =
      inputPlugs.length === node.input_plugs.length &&
      inputPlugs.every(({ id }, index) => id === node.input_plugs[index]?.id);
    // Import and definition renames must never publish dangling references.
    if (!unchanged || "definitions" in patch) {
      return [
        {
          kind: "update_node_configuration_and_input_plugs",
          node_id: nodeId,
          config: { ...node.config, ...patch },
          input_plugs: inputPlugs,
        },
      ];
    }
  }
  return Object.entries(patch).map(([field, value]) => ({
    kind: "update_node_configuration",
    node_id: nodeId,
    field,
    value,
  }));
}
