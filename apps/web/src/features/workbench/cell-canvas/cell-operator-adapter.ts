/**
 * Operator and collection cards, and the graph commands that edit the nodes
 * behind them.
 *
 * A node card is the one kind whose shape is authored rather than derived: its
 * width, body height and appendix come back as `GraphNodeLayout`, so every
 * command this module emits is clamped through the shared layout serializer
 * before it reaches the wire.
 */
import { canonicalManifest } from "../authoring/python-editor/editor-reducer";
import {
  ADD_PYTHON_INPUT,
  PYTHON_OPERATOR,
} from "../authoring/python-editor/python-input";
import { AREA_BAND_MIN_CELLS, PYTHON_EDITOR_CELLS } from "./cell-card-geometry";
import type { AreaStepSurface } from "./cell-contracts";
import { isSelectArea } from "../authoring/tiff-window-commands";
import { readTiffWindow } from "../artifacts/tiff-window";
import type { NodeRegistry, NodeSpec, Port, ServiceContract } from "@/lib/api";

import {
  DEFAULT_ARTIFACT_CARD_WIDTH,
  cardArtifactRefs,
  type ArtifactCardValue,
} from "../artifacts/artifact-card";
import {
  BODY_HEIGHT_MIN,
  DEFAULT_NODE_PLACEMENT_HEIGHT,
  DEFAULT_NODE_WIDTH,
  NODE_WIDTH_MIN,
  type SavedNodeLayout,
  serializeNodeLayout,
} from "../authoring/node-layout";
import {
  createWorkflowNodeData,
  defaultNodeConfig,
  isServiceProviderNode,
  type WorkflowNodeData,
} from "../authoring/types";
import {
  resolveGraphSemantics,
  type ResolvedGraphSemantics,
} from "../authoring/graph-semantics";
import {
  COLLECTION_OPERATOR_ID,
  COLLECTION_PORT,
  isCollectionSpec,
} from "../authoring/collection-spec";
import {
  hasMalformedSchemaBuilderFieldType,
  readSchemaBuilderFields,
  SCHEMA_BUILDER_OPERATOR_ID,
  schemaBuilderPlugsByField,
} from "../authoring/schema-builder";
import { addNodeCommand } from "../authoring/graph-document-adapter";
import {
  emptyCanvasDocument,
  type AuthoredGraphDocument,
  type AuthoredGraphEdge,
  type AuthoredGraphNode,
  type AuthoredGraphOrigin,
  type GraphCommand,
} from "../authoring/graph-document";
import {
  nodeSecretBindingReady,
  nodeSecretDependencyRevision,
  nodeSecretInputs,
  type NodeCredentialController,
  type WorkflowNodeSecretStatuses,
} from "../authoring/node-secrets";
import {
  fieldDisplayTitle,
  schemaFields,
  validateConfig,
} from "../config-ui/config-schema";
import {
  portsReferencedBySchema,
  resolvePortTableSources,
  type TableColumnFetchScope,
} from "../config-ui/table-columns";
import {
  operatorFields,
  operatorPortLabel,
} from "../config-ui/operator-fields";
import { connectedInputPortsForDocumentNode } from "../config-ui/connected-inputs";
import {
  exclusiveInputLabel,
  exclusiveInputReason,
  gatedOutputForPort,
  gatedOutputLabel,
  notProducedInputReasons,
  unsupportedOutputForPort,
  unsupportedOutputLabel,
  unsupportedServiceInputForPort,
  type ProviderOutputEdge,
  type ProviderOutputNode,
  type ProviderOutputOrigin,
} from "../authoring/provider-outputs";
import { visibleEngineCandidates } from "../authoring/service-engine-prompt";

import { countConfigShelfCells } from "./cell-card-geometry";
import { buildSchemaConfigEntries } from "./cell-config-plan";
import type {
  CellCardSurfaceData,
  CellConfigBinding,
  CellExecutionAppendixSpec,
  CellInstancePlugGroup,
  CellResizeCommit,
  CellSecretInputSpec,
  CollectionCardSurfaceData,
  ServicePortPrompt,
} from "./cell-contracts";
import {
  MAX_CARD_HEIGHT_CELLS,
  MAX_CARD_WIDTH_CELLS,
  MIN_CARD_WIDTH_CELLS,
  MIN_OPERATOR_HEIGHT_CELLS,
  PLUG_SEPARATOR,
  cardArtifactValue,
  collectionTypeLabel,
  cellOriginFromWorld,
  portArtifactType,
  portTypeId,
  servicePortContractLabel,
  snapPixelsToCell,
  targetPortId,
} from "./cell-adapter-shared";
import {
  CELL_SIZE,
  portAnchorCenter,
  type WorldPoint,
  FIRST_PORT_ROW,
  PORT_ROW_PITCH,
  STRIP_FIRST_PORT_ROW,
  type CellCardModel,
  type CellConfigBindingSource,
  type CellPort,
  cellToWorldOrigin,
  collectionHeightCells,
} from "./cell-model";
import {
  boundConfigFieldsInDocument,
  configFieldOfPort,
  configInputPorts,
  findInputPort,
  isConfigFieldPromoted,
} from "../authoring/config-input-ports";
import { formatArtifactTypeLabel } from "../artifacts/artifact-type-label";
import { artifactTypeKey } from "../artifacts/artifact-type-key";

/** A single metadata-only row needs just three cells with the header. */
const MIN_APPENDIX_CELLS = 4;
const MIN_SINGLE_OUTPUT_APPENDIX_CELLS = 3;
/** A collapsed execution appendix sits in two cells (45px inside the plate). */
const COLLAPSED_APPENDIX_CELLS = 2;
/** Six metadata rows or three content previews before the list scrolls. */
const APPENDIX_MAX_BODY_CELLS = 6;

/**
 * Reserve space before a preview loads, so network responses never move
 * the card or its connected wires.
 */
export function appendixExpandedHeightCells(
  appendix: Pick<CellExecutionAppendixSpec, "heightCells" | "outputs" | "kind">,
): number {
  if (appendix.kind !== "error" && appendix.outputs?.length) {
    const bodyCells = appendix.outputs.reduce(
      (cells, output) => cells + (output.preview ? 2 : 1),
      0,
    );
    const outputCells = Math.min(
      Math.max(MIN_SINGLE_OUTPUT_APPENDIX_CELLS, 2 + bodyCells),
      2 + APPENDIX_MAX_BODY_CELLS,
    );
    return Math.max(outputCells, appendix.heightCells);
  }
  return Math.max(MIN_APPENDIX_CELLS, appendix.heightCells);
}

export interface CellNodeRunState {
  area?: Pick<AreaStepSurface, "workspaceId" | "input" | "scanTitle">;
  status?: CellCardModel["status"];
  statusLabel?: string;
  runDisabled?: boolean;
  /** Why the header run control is unavailable, when the graph itself cannot run. */
  runDisabledReason?: string;
  appendix?: CellExecutionAppendixSpec | null;
}

/**
 * Credential statuses and saved nodes for one Graph. The caller owns the store.
 */
export interface CellNodeSecretState {
  statuses: Readonly<Record<string, WorkflowNodeSecretStatuses>>;
  /** The nodes as last saved; `null` while the graph has never been saved. */
  savedNodes: readonly AuthoredGraphNode[] | null;
  /** Names the graph and room epoch a key was written for. */
  scope: string;
  vault?: NodeCredentialController & {
    workspaceId: string;
    canManageShared: boolean;
    canEditShared: boolean;
    canVerify: boolean;
    settingsHref?: string;
  };
}

/**
 * Each credential slot a node declares, with its status. A configured binding
 * is stale if the node's local settings differ from the saved settings.
 */
function nodeSecretSurface(
  node: AuthoredGraphNode,
  spec: NodeSpec,
  secrets: CellNodeSecretState | undefined,
): CellSecretInputSpec[] {
  const savedNode = secrets?.savedNodes?.find(
    (candidate) => candidate.id === node.id,
  );
  const vault = secrets?.vault;
  return nodeSecretInputs(spec).map((input) => {
    const stored = secrets?.statuses[node.id]?.[input.name] ?? {
      state: "unknown" as const,
    };
    const ready = nodeSecretBindingReady(input, node, savedNode);
    const status =
      !ready && stored.state === "configured"
        ? { state: "stale" as const }
        : stored;
    return {
      name: input.name,
      title: input.title,
      ...(input.description ? { description: input.description } : {}),
      state: status.state,
      ...(status.message ? { message: status.message } : {}),
      ready,
      ...(vault && stored.remote && input.providerKind
        ? {
            vault: {
              workspaceId: vault.workspaceId,
              canManageShared: vault.canManageShared,
              canEditShared: vault.canEditShared,
              canVerify: vault.canVerify,
              ...(vault.settingsHref
                ? { settingsHref: vault.settingsHref }
                : {}),
              credentials: vault.credentials.filter(
                (credential) => credential.provider_kind === input.providerKind,
              ),
              status: stored.remote,
              provider: {
                kind: input.providerKind,
                fields: input.configDependencies,
                defaults: Object.fromEntries(
                  input.configDependencies.flatMap((name) => {
                    const value: unknown = savedNode?.config?.[name];
                    const properties = spec.config_schema.properties;
                    const schema: unknown =
                      properties && typeof properties === "object"
                        ? Object.getOwnPropertyDescriptor(properties, name)
                            ?.value
                        : undefined;
                    const defaultValue =
                      schema &&
                      typeof schema === "object" &&
                      "default" in schema
                        ? schema.default
                        : undefined;
                    if (typeof value === "string") return [[name, value]];
                    return typeof defaultValue === "string"
                      ? [[name, defaultValue]]
                      : [];
                  }),
                ),
              },
              select: (selection) =>
                vault.selectCredential(node.id, input.name, selection),
              verify: () => vault.verifyCredential(node.id, input.name),
              refresh: vault.refreshCredentials,
            },
          }
        : {}),
      revision: `${secrets?.scope ?? "unsaved"}:${nodeSecretDependencyRevision(input, node.config ?? {})}`,
    };
  });
}

type PlugConnection = AuthoredGraphEdge | AuthoredGraphOrigin;

function connectionsByNode(document: AuthoredGraphDocument) {
  const byNode = new Map<string, Map<string, PlugConnection>>();
  for (const connection of [...document.origins, ...document.edges]) {
    if (!connection.to_plug) continue;
    let byPort = byNode.get(connection.to_node);
    if (!byPort) {
      byPort = new Map();
      byNode.set(connection.to_node, byPort);
    }
    const portId = targetPortId(connection.to_port, connection.to_plug);
    if (!byPort.has(portId)) byPort.set(portId, connection);
  }
  return byNode;
}

function exactOriginCardKey(
  value: ArtifactCardValue | null | undefined,
): string | null {
  if (!value) return null;
  const refs = cardArtifactRefs(value);
  if (refs.length === 0) return null;
  const ids = refs
    .map((ref) => ref.artifact_id)
    .sort()
    .join(",");
  const shape = "item_refs" in value ? "many" : "one";
  return `${value.artifact_type}@${value.schema_version}:${shape}:${ids}`;
}

function indexOriginCardTitles(cards: AuthoredGraphDocument["cards"]) {
  const cardsById = new Map<string, AuthoredGraphDocument["cards"][number]>();
  const titlesByArtifacts = new Map<string, string | null>();
  for (const card of cards) {
    cardsById.set(card.id, card);
    const key = exactOriginCardKey(cardArtifactValue(card));
    if (!key) continue;
    if (titlesByArtifacts.has(key)) {
      titlesByArtifacts.set(key, null);
      continue;
    }
    titlesByArtifacts.set(key, card.title?.trim() || null);
  }
  return { cardsById, titlesByArtifacts };
}

function originCardTitle(origin: AuthoredGraphOrigin, sources: PlugSources) {
  if (origin.source_card_ids != null) {
    if (origin.source_card_ids.length !== 1) return undefined;
    const cardId = origin.source_card_ids[0];
    return cardId
      ? sources.cardsById.get(cardId)?.title?.trim() || undefined
      : undefined;
  }
  const key = exactOriginCardKey(origin.value);
  if (!key) return undefined;
  return sources.titlesByArtifacts.get(key) ?? undefined;
}

interface PlugSources {
  nodes: ReadonlyMap<
    string,
    { node: AuthoredGraphNode; spec: NodeSpec | undefined }
  >;
  cardsById: ReadonlyMap<string, AuthoredGraphDocument["cards"][number]>;
  titlesByArtifacts: ReadonlyMap<string, string | null>;
  catalog: NodeRegistry["artifact_types"];
}

function plugConnectionMeta(connection: PlugConnection, sources: PlugSources) {
  if ("value" in connection) {
    const { value } = connection;
    const type = {
      id: value.artifact_type,
      schema_version: value.schema_version,
    };
    const label =
      originCardTitle(connection, sources) ??
      formatArtifactTypeLabel(type, sources.catalog);
    const count = "item_refs" in value ? value.item_refs.length : null;
    const connectionMeta =
      count === null
        ? label
        : `${label} · ${count} ${count === 1 ? "item" : "items"}`;
    const typeKey = artifactTypeKey(type);
    return {
      connectionMeta,
      ...(label !== typeKey
        ? { connectionMetaTitle: `${connectionMeta} · ${typeKey}` }
        : {}),
    };
  }

  const source = sources.nodes.get(connection.from_node);
  const title = source?.node.config?.title;
  const name = typeof title === "string" ? title.trim() : "";
  const port = source?.spec?.outputs.find(
    (output) => output.name === connection.from_port,
  );
  const output = `${source?.spec?.title || "Step"} → ${port?.title || connection.from_port}`;
  const off = connection.enabled === false ? " · off" : "";
  return {
    connectionMeta: `${name || output}${off}`,
    ...(name ? { connectionMetaTitle: `${name} · ${output}${off}` } : {}),
  };
}

function plugOrderHint(operatorId: string, portName: string) {
  if (operatorId === "gis.map.compose" && portName === "layers")
    return "Drawn bottom to top";
  if (operatorId === "gis.map.raster_mosaic" && portName === "rasters")
    return "Stacked bottom to top";
  if (operatorId === "eval.compare" && portName === "summaries")
    return "#1 is baseline";
}

/**
 * Ports of a node, {@link PORT_ROW_PITCH} rows apart. An operator's fixed
 * ports pair up by row from {@link FIRST_PORT_ROW} and its instance plugs
 * follow in their own band, each group closing with its "Add" row and an
 * empty row — except a schema builder's groups, whose plugs are the fields'
 * own plugs: they close with the empty row only and offer no "Add" row. A
 * collection's plugs are its member rows, so they start level with its
 * output at {@link STRIP_FIRST_PORT_ROW}.
 */
function nodePorts(
  node: AuthoredGraphNode,
  spec: NodeSpec | undefined,
  connections: ReadonlyMap<string, PlugConnection> | undefined,
  collectionPlugs: AuthoredGraphNode["input_plugs"] | undefined,
  sources: PlugSources,
  effectiveOutputShapes: ReadonlyMap<string, Port["shape"]> | undefined,
  serviceContracts?: readonly ServiceContract[],
  configPorts: readonly ConfigBandPort[] = [],
) {
  const isCollection = collectionPlugs !== undefined;
  const inputs = spec?.inputs ?? [];
  const configPortByName = new Map(
    configPorts.map((entry) => [entry.port.name, entry]),
  );
  // A setting in the port band is one more input row, after the node's own.
  const fixedInputs = [
    ...inputs.filter((port) => !port.instance_plugs),
    ...configPorts.map((entry) => entry.port),
  ];
  const outputs = spec?.outputs ?? [];
  const firstRow = isCollection ? STRIP_FIRST_PORT_ROW : FIRST_PORT_ROW;
  const fixedPort = (port: Port, index: number): CellPort => {
    const id =
      port.direction === "input" ? targetPortId(port.name, null) : port.name;
    const identity = id === port.name ? { id } : { id, portName: port.name };
    if (port.kind === "service") {
      return {
        ...identity,
        name: port.title || port.name,
        direction: port.direction,
        rowOffset: firstRow + index * PORT_ROW_PITCH,
        artifactTypeId: port.service_contracts?.[0]?.id ?? "service",
        shape: port.shape,
        required: port.required,
        kind: "service",
        serviceContractLabel: servicePortContractLabel(port, serviceContracts),
      };
    }
    const config =
      port.direction === "input" ? configPortByName.get(port.name) : undefined;
    return {
      ...identity,
      name: config?.label ?? (port.title || port.name),
      direction: port.direction,
      rowOffset: firstRow + index * PORT_ROW_PITCH,
      artifactTypeId: portTypeId(node, port),
      artifactSchemaVersion: portArtifactType(node, port)?.schema_version,
      shape:
        port.direction === "output"
          ? (effectiveOutputShapes?.get(port.name) ?? port.shape)
          : port.shape,
      required: port.required,
      ...(config
        ? {
            configField: config.field,
            ...(config.source ? { configSource: config.source } : {}),
          }
        : {}),
    };
  };
  const ports = [...fixedInputs.map(fixedPort), ...outputs.map(fixedPort)];
  const python = spec?.operator_id === PYTHON_OPERATOR;
  if (python)
    ports.push({
      id: ADD_PYTHON_INPUT,
      name: "+ Add input",
      direction: "input",
      rowOffset: firstRow + fixedInputs.length * PORT_ROW_PITCH,
      artifactTypeId: "artifact",
      shape: "one",
      required: false,
    });
  const groups: CellInstancePlugGroup[] = [];
  const fixedPortRows = isCollection
    ? fixedInputs.length
    : Math.max(fixedInputs.length + Number(python), outputs.length);
  let nextRow =
    fixedPortRows === 0
      ? firstRow
      : isCollection
        ? firstRow + fixedPortRows * PORT_ROW_PITCH
        : firstRow + (fixedPortRows - 1) * PORT_ROW_PITCH + 2;

  // A schema builder's plugs belong to its fields: each carries its field's
  // name, and one appears or goes away only with the field's type.
  const isSchemaBuilder = node.operator_id === SCHEMA_BUILDER_OPERATOR_ID;

  for (const port of inputs) {
    if (!port.instance_plugs) continue;
    const title = port.title || port.name;
    const artifactTypeId = portTypeId(node, port);
    const startRowOffset = nextRow;
    const canAdd = !isSchemaBuilder;
    const ownPlugs =
      collectionPlugs && port.name === COLLECTION_PORT
        ? collectionPlugs
        : node.input_plugs.filter((plug) => plug.port === port.name);
    const labels = new Map<(typeof ownPlugs)[number], string>();
    if (isSchemaBuilder) {
      const fields = readSchemaBuilderFields(node.config?.fields);
      const plugsByField = schemaBuilderPlugsByField(
        fields,
        ownPlugs,
        (plug) => connections?.has(targetPortId(port.name, plug.id)) ?? false,
        {
          plugId: (plug) => plug.id,
          hasMalformedTypes: hasMalformedSchemaBuilderFieldType(
            node.config?.fields,
          ),
        },
      );
      for (const field of fields) {
        const plug = plugsByField.get(field.id);
        if (plug) labels.set(plug, field.name.trim() || "Unnamed field");
      }
    }
    const plugs = ownPlugs.map((plug, index) => {
      const id = targetPortId(port.name, plug.id);
      const label = labels.get(plug) ?? `${title} #${index + 1}`;
      ports.push({
        id,
        plug,
        name: label,
        direction: "input",
        rowOffset: nextRow,
        artifactTypeId,
        artifactSchemaVersion: portArtifactType(node, port)?.schema_version,
        shape: port.shape,
        required: port.required,
      });
      nextRow += PORT_ROW_PITCH;
      const connection = connections?.get(id);
      return {
        plugId: plug.id,
        label,
        connected: !!connection,
        ...(connection && !isCollection
          ? plugConnectionMeta(connection, sources)
          : {}),
      };
    });
    if (canAdd || plugs.length > 0) {
      groups.push({
        portName: port.name,
        title,
        artifactTypeId,
        shape: port.shape,
        startRowOffset,
        orderHint: plugOrderHint(node.operator_id, port.name),
        plugs,
        canAdd,
      });
      // The "Add" row (1 cell) and the empty row under it (1 cell); without an
      // add row only the separator row remains.
      nextRow += canAdd ? 2 : 1;
    }
  }
  return { ports, groups, nextRow };
}

function collectionSurface(
  node: AuthoredGraphNode,
  spec: NodeSpec | undefined,
  connections: ReadonlyMap<string, PlugConnection> | undefined,
  specsByNode: ReadonlyMap<string, NodeSpec | undefined>,
  catalog: NodeRegistry["artifact_types"],
) {
  const items = node.input_plugs.filter(
    (plug) => plug.port === COLLECTION_PORT,
  );
  const visiblePlugs: typeof items = [];
  let spare: (typeof items)[number] | undefined;
  const port = spec?.inputs.find((input) => input.name === COLLECTION_PORT);
  const artifactType = portArtifactType(node, port);
  const artifactTypeId =
    artifactType?.id ?? port?.artifact_type_variable ?? "artifact";
  const typeLabel = collectionTypeLabel(artifactType, catalog);
  const members: CollectionCardSurfaceData["members"][number][] = [];

  // Index before skipping gaps. Handles follow the compact rows, while a
  // move targets the neighbouring member's original slot on the items port.
  for (const [portIndex, plug] of items.entries()) {
    const connection = connections?.get(targetPortId(plug.port, plug.id));
    if (!connection) {
      spare ??= plug;
      continue;
    }
    visiblePlugs.push(plug);
    if ("value" in connection) {
      const value = connection.value;
      const originType = collectionTypeLabel(
        { id: value.artifact_type, schema_version: value.schema_version },
        catalog,
      );
      members.push({
        id: plug.id,
        portIndex,
        label: originType,
        artifactTypeId: value.artifact_type,
        typeLabel: originType,
      });
    } else {
      const sourceSpec = specsByNode.get(connection.from_node);
      const sourcePort = sourceSpec?.outputs.find(
        (output) => output.name === connection.from_port,
      );
      members.push({
        id: plug.id,
        portIndex,
        label: `${sourceSpec?.title || "Output"} → ${sourcePort?.title || connection.from_port}`,
        artifactTypeId,
        typeLabel,
      });
    }
  }
  if (spare) visiblePlugs.push(spare);
  const surface: CollectionCardSurfaceData = {
    kind: "collection",
    artifactTypeId,
    typeLabel,
    members,
    showSparePlug: true,
    sparePlugId: spare?.id ?? null,
  };
  return { surface, visiblePlugs };
}

/** A setting drawn as a port-band row: wired, or promoted by a person. */
interface ConfigBandPort {
  readonly port: Port;
  readonly field: string;
  /** The setting's name, as its inline label reads. */
  readonly label: string;
  readonly source?: CellConfigBindingSource;
}

/**
 * Where each setting of `node` that an edge or a Library origin may fill is
 * drawn. One something fills, or one a person promoted, is a port-band row,
 * in the order the node declares them; the rest stay inline editors, each
 * with the binding its label row and Library drop use.
 *
 * An edge names the step and output it reads; an origin names the Library
 * value's type, since the graph keeps no title for it. A disabled edge leaves
 * the typed value in force, but while nothing else fills the setting it still
 * names its source, so its pipe has a row to end on.
 */
function configFieldPlacement(
  node: AuthoredGraphNode,
  spec: NodeSpec,
  document: AuthoredGraphDocument,
  specsByNode: ReadonlyMap<string, NodeSpec | undefined>,
  catalog: NodeRegistry["artifact_types"],
  sections: Readonly<Record<string, boolean>> | undefined,
): {
  inline: Map<string, CellConfigBinding>;
  portBand: ConfigBandPort[];
} {
  const inline = new Map<string, CellConfigBinding>();
  const portBand: ConfigBandPort[] = [];
  const declared = configInputPorts(spec).flatMap((port) => {
    const field = port.config_field ?? configFieldOfPort(port.name);
    return field ? [{ port, field }] : [];
  });
  if (declared.length === 0) return { inline, portBand };

  const sources = new Map<string, CellConfigBindingSource>();
  const bind = (portName: string, source: CellConfigBindingSource) => {
    const field = configFieldOfPort(portName);
    if (field && !sources.has(field)) sources.set(field, source);
  };
  const bindEdge = (edge: AuthoredGraphEdge) => {
    const sourceSpec = specsByNode.get(edge.from_node);
    const sourcePort = sourceSpec?.outputs.find(
      (output) => output.name === edge.from_port,
    );
    const step = sourceSpec?.title || "Step";
    const output = sourcePort?.title || edge.from_port;
    const off = edge.enabled === false;
    bind(edge.to_port, {
      kind: "edge",
      label: `${step} → ${output}${off ? " · off" : ""}`,
      title: `From ${step}, output ${output}${
        off ? " (the connection is off)" : ""
      }`,
    });
  };
  const edges = document.edges.filter((edge) => edge.to_node === node.id);
  for (const edge of edges) {
    if (edge.enabled !== false) bindEdge(edge);
  }
  for (const origin of document.origins) {
    if (origin.to_node !== node.id) continue;
    const type = {
      id: origin.value.artifact_type,
      schema_version: origin.value.schema_version,
    };
    bind(origin.to_port, {
      kind: "origin",
      label: `Library · ${formatArtifactTypeLabel(type, catalog)}`,
      title: `From the Library: ${artifactTypeKey(type)}`,
    });
  }
  for (const edge of edges) {
    if (edge.enabled === false) bindEdge(edge);
  }

  const schemaByName = new Map(
    schemaFields(spec.config_schema).map((field) => [field.name, field]),
  );
  for (const { port, field } of declared) {
    const source = sources.get(field);
    if (source || isConfigFieldPromoted(sections, field)) {
      const schemaField = schemaByName.get(field);
      portBand.push({
        port,
        field,
        label: schemaField
          ? fieldDisplayTitle(schemaField)
          : port.title || field,
        ...(source ? { source } : {}),
      });
    } else {
      inline.set(field, {
        portId: port.name,
        artifactTypeId: port.artifact_type?.id ?? "artifact",
      });
    }
  }
  return { inline, portBand };
}

/**
 * Every node card in the document, operator or collection, with the surface
 * data its card paints and the catalogued spec it was placed from. The specs
 * come back too: a following artifact card names its producer's output port
 * through them.
 */
export function buildOperatorCardsAndSurfaces(
  document: AuthoredGraphDocument,
  registry: NodeRegistry,
  options?: {
    semantics?: ResolvedGraphSemantics;
    nodeRunState?: Readonly<Record<string, CellNodeRunState>>;
    collapsedAppendices?: ReadonlySet<string>;
    /** Config sections opened or closed, by node id, then by section key. */
    configSections?: Readonly<
      Record<string, Readonly<Record<string, boolean>>>
    >;
    secrets?: CellNodeSecretState;
    /** Workspace Settings link for an empty engine port. Owners only. */
    engineSettingsHref?: string;
    /** Latest result fingerprint per node id, for upstream table column pickers. */
    fingerprintsByNodeId?: Readonly<Record<string, string | null | undefined>>;
    /** Card titles by card id, for origin labels in table column pickers. */
    cardTitlesById?: Readonly<Record<string, string | undefined>>;
    /** Workspace/graph fetch scope for upstream table column pickers. */
    tableColumnScope?: TableColumnFetchScope | null;
    /** Applies a multi-field config patch (used by 1-click Auto-fill). */
    onOperatorConfigChange?: (
      nodeId: string,
      patch: Record<string, unknown>,
    ) => void;
  },
): {
  cards: CellCardModel[];
  surfaces: Map<string, CellCardSurfaceData>;
  specsByNode: Map<string, NodeSpec | undefined>;
} {
  const semantics =
    options?.semantics ?? resolveGraphSemantics(document, registry);
  const cards: CellCardModel[] = [];
  const surfaces = new Map<string, CellCardSurfaceData>();
  const specsByNode = new Map(
    document.nodes.map((node) => [
      node.id,
      semantics.nodes.get(node.id)?.displaySpec ?? undefined,
    ]),
  );
  const connections = connectionsByNode(document);
  const outputNodes: ProviderOutputNode[] = document.nodes.flatMap((node) => {
    const nodeSpec = specsByNode.get(node.id);
    return nodeSpec ? [{ id: node.id, data: { spec: nodeSpec } }] : [];
  });
  const outputEdges: ProviderOutputEdge[] = document.edges.map((edge) => ({
    source: edge.from_node,
    target: edge.to_node,
    sourcePort: edge.from_port,
    targetPort: edge.to_port,
    data: { enabled: edge.enabled !== false },
  }));
  const sources = new Map(
    document.nodes.map((node) => [
      node.id,
      { node, spec: specsByNode.get(node.id) },
    ]),
  );
  const originCards = indexOriginCardTitles(document.cards);
  const plugSources = {
    nodes: sources,
    ...originCards,
    catalog: registry.artifact_types,
  };
  const columnNodes = document.nodes.map((node) => ({
    id: node.id,
    title: specsByNode.get(node.id)?.title || node.operator_id,
    outputs: specsByNode.get(node.id)?.outputs,
  }));
  const columnEdges = document.edges.map((edge) => ({
    source: edge.from_node,
    sourcePort: edge.from_port,
    target: edge.to_node,
    targetPort: edge.to_port,
    enabled: edge.enabled !== false,
  }));

  for (const node of document.nodes) {
    const nodeSemantics = semantics.nodes.get(node.id);
    const spec = specsByNode.get(node.id);
    const runState = options?.nodeRunState?.[node.id];
    const isCollection =
      isCollectionSpec(spec) || node.operator_id === COLLECTION_OPERATOR_ID;
    const kind = isCollection ? "collection" : "operator";
    const defaultWidth = isCollection
      ? DEFAULT_ARTIFACT_CARD_WIDTH
      : DEFAULT_NODE_WIDTH;
    const widthCells = Math.max(
      MIN_CARD_WIDTH_CELLS,
      snapPixelsToCell(node.layout?.width ?? defaultWidth),
    );
    const nodeConnections = connections.get(node.id);
    const configSections = options?.configSections?.[node.id];
    const configPlacement =
      spec && !isCollection
        ? configFieldPlacement(
            node,
            spec,
            document,
            specsByNode,
            registry.artifact_types,
            configSections,
          )
        : undefined;
    const collection = isCollection
      ? collectionSurface(
          node,
          spec,
          nodeConnections,
          specsByNode,
          registry.artifact_types,
        )
      : null;

    const built = nodePorts(
      node,
      spec,
      nodeConnections,
      collection?.visiblePlugs,
      plugSources,
      isCollection ? undefined : nodeSemantics?.effectiveOutputShapes,
      registry.service_contracts,
      configPlacement?.portBand,
    );
    const inputReasons = spec
      ? notProducedInputReasons(
          node.id,
          outputNodes,
          outputEdges,
          document.origins,
        )
      : [];
    const ports = built.ports.map((port) => {
      const caption = mutedPortCaption(
        port,
        node.id,
        spec,
        outputNodes,
        outputEdges,
        document.origins,
        inputReasons,
      );
      let nextPort = caption ? { ...port, mutedCaption: caption } : port;
      if (
        !caption &&
        node.operator_id === "table.apply_decisions" &&
        port.direction === "input" &&
        port.id === "decisions"
      ) {
        const hasEdge = document.edges.some(
          (edge) =>
            edge.to_node === node.id &&
            edge.to_port === "decisions" &&
            edge.enabled !== false,
        );
        const origin = document.origins.find(
          (entry) => entry.to_node === node.id && entry.to_port === "decisions",
        );
        const isCardOrigin =
          (origin?.source_card_ids?.filter(Boolean).length ?? 0) > 0;
        if (!hasEdge && !isCardOrigin) {
          nextPort = origin
            ? {
                ...nextPort,
                helperCaption: "saved",
                helperTitle: "Auto-managed in Review",
              }
            : {
                ...nextPort,
                helperCaption: "auto",
                helperTitle: "Auto-created on first save",
              };
        }
      }
      const name = operatorPortLabel(spec, port);
      return name ? { ...nextPort, name } : nextPort;
    });
    const groups = built.groups;
    const nextRow = built.nextRow;
    const servicePortPrompts =
      spec && !isCollection
        ? servicePortPromptsFor(
            node.id,
            spec,
            document,
            registry,
            options?.engineSettingsHref,
          )
        : undefined;
    const connectedInputPorts =
      spec && !isCollection
        ? connectedInputPortsForDocumentNode({
            nodeId: node.id,
            spec,
            edges: document.edges,
            origins: document.origins,
            sources,
            conversions: registry.artifact_conversions,
            artifactTypes: registry.artifact_types,
          })
        : undefined;
    const config = node.config ?? {};
    const boundFields = boundConfigFieldsInDocument(node.id, document);
    // A setting in the port band leaves the config band, so it never shows
    // twice and the band's shelves stay exactly as they are without it.
    const portBandFields = new Set(
      configPlacement?.portBand.map((entry) => entry.field),
    );
    const fields = operatorFields(spec, connectedInputPorts);
    const configFields = isCollection
      ? []
      : buildSchemaConfigEntries({
          fields: fields.filter((field) => !portBandFields.has(field.name)),
          config,
          // A wired setting takes the value that arrives, not the typed one.
          issues: validateConfig(spec?.config_schema, config, boundFields),
          connectedPorts: connectedInputPorts,
          sections: configSections,
          ...(configPlacement?.inline.size
            ? { bindings: configPlacement.inline }
            : {}),
        });
    // Keys live behind the header's key button, so they cost the band nothing.
    const secretInputs =
      spec && !isCollection
        ? nodeSecretSurface(node, spec, options?.secrets)
        : [];
    const areaCells = spec && isSelectArea(spec) ? AREA_BAND_MIN_CELLS : 0;
    const appendixHeight = node.layout?.appendix_height ?? 0;
    const savedAppendixCells =
      appendixHeight > 0
        ? Math.max(MIN_APPENDIX_CELLS, Math.ceil(appendixHeight / CELL_SIZE))
        : 0;
    const rawAppendix: CellExecutionAppendixSpec | null =
      areaCells && runState?.appendix?.kind !== "error"
        ? null
        : runState?.appendix !== undefined
          ? runState.appendix
          : savedAppendixCells > 0
            ? {
                kind: "output",
                title: "Outputs",
                kindBadge: "Output",
                heightCells: savedAppendixCells,
                summaryText: "",
              }
            : null;
    const collapsedFromSet = options?.collapsedAppendices?.has(node.id);
    const isAppendixCollapsed =
      rawAppendix != null &&
      (collapsedFromSet || rawAppendix.collapsed === true);
    const expandedAppendixCells = rawAppendix
      ? appendixExpandedHeightCells(rawAppendix)
      : 0;
    const appendix: CellExecutionAppendixSpec | null = rawAppendix
      ? isAppendixCollapsed ||
        rawAppendix.collapsed !== undefined ||
        expandedAppendixCells !== rawAppendix.heightCells
        ? {
            ...rawAppendix,
            heightCells: expandedAppendixCells,
            ...(isAppendixCollapsed || rawAppendix.collapsed !== undefined
              ? { collapsed: isAppendixCollapsed }
              : {}),
          }
        : rawAppendix
      : null;
    const effectiveAppendixCells = appendix
      ? isAppendixCollapsed
        ? COLLAPSED_APPENDIX_CELLS
        : expandedAppendixCells
      : 0;
    // Counted the way the card lays its two-column shelves out. The `Advanced`
    // row is one of those shelves in both states and the fields it discloses
    // are counted with it, so opening the section grows the card by whole
    // cells and the ports above the band never shift.
    const pythonConfig =
      spec?.operator_id === PYTHON_OPERATOR
        ? { ...defaultNodeConfig(spec), ...config }
        : null;
    const python =
      pythonConfig && spec
        ? {
            code:
              typeof pythonConfig.code === "string" ? pythonConfig.code : "",
            manifest: canonicalManifest(pythonConfig.ports),
            sha256:
              typeof pythonConfig.code_sha256 === "string"
                ? pythonConfig.code_sha256
                : "",
            inputs: spec.inputs.filter((port) => port.kind === "artifact"),
            outputs: spec.outputs,
          }
        : undefined;
    const configCells =
      countConfigShelfCells(configFields) + (python ? PYTHON_EDITOR_CELLS : 0);
    // Config shelves end on an empty row so the plate's bottom inset never
    // clips their last control; an appendix closes the card itself.
    const tailCells =
      effectiveAppendixCells > 0
        ? effectiveAppendixCells
        : configCells > 0
          ? 1
          : 0;
    const bandCells = collection
      ? collectionHeightCells(
          collection.surface.members.length +
            (collection.surface.showSparePlug ? 1 : 0),
        )
      : nextRow + areaCells + configCells + tailCells;
    const minHeightCells = collection
      ? collectionHeightCells(1)
      : Math.max(
          MIN_OPERATOR_HEIGHT_CELLS,
          areaCells || python ? bandCells : nextRow,
        );
    const heightCells = Math.max(
      minHeightCells,
      bandCells,
      snapPixelsToCell(node.layout?.body_height ?? 0) + effectiveAppendixCells,
    );

    cards.push({
      id: node.id,
      title: spec?.title || node.operator_id,
      subtitle: spec?.description || node.operator_id,
      kind,
      ...(runState?.status !== undefined ? { status: runState.status } : {}),
      ...cellOriginFromWorld(node.position),
      widthCells,
      heightCells,
      ports,
      resizable: true,
      resizeBounds: {
        minWidthCells: MIN_CARD_WIDTH_CELLS,
        maxWidthCells: MAX_CARD_WIDTH_CELLS,
        minHeightCells,
        maxHeightCells: MAX_CARD_HEIGHT_CELLS,
      },
    });
    const tableColumnSources =
      spec &&
      !isCollection &&
      portsReferencedBySchema(spec.config_schema).length > 0
        ? resolvePortTableSources({
            nodeId: node.id,
            spec,
            nodes: columnNodes,
            edges: columnEdges,
            origins: document.origins,
            fingerprintsByNodeId: options?.fingerprintsByNodeId ?? {},
            cardTitlesById: options?.cardTitlesById,
          })
        : undefined;
    const onAutoFillColumns =
      node.operator_id === "table.apply_decisions" &&
      options?.onOperatorConfigChange
        ? (patch: Record<string, string>) =>
            options.onOperatorConfigChange?.(node.id, patch)
        : undefined;
    surfaces.set(
      node.id,
      collection?.surface ?? {
        kind: "operator",
        operatorId: node.operator_id,
        ...(python ? { python } : {}),
        ...(areaCells
          ? {
              areaPreview: {
                scanTitle: runState?.area?.scanTitle,
                workspaceId: runState?.area?.workspaceId ?? "",
                input: runState?.area?.input ?? { kind: "none" as const },
                bandCells: areaCells + heightCells - bandCells,
                page: Number(config.page ?? 0),
                window:
                  config.scope === "Selected area"
                    ? readTiffWindow({
                        page: 0,
                        col: 0,
                        row: 0,
                        width: 512,
                        height: 512,
                        ...config,
                      })
                    : null,
                boundFields: fields
                  .filter((field) => boundFields.has(field.name))
                  .map((field) => field.title ?? field.name),
              },
            }
          : {}),
        ...(spec && isServiceProviderNode(spec) ? { isEngine: true } : {}),
        ...(runState?.statusLabel !== undefined
          ? { statusLabel: runState.statusLabel }
          : {}),
        ...(runState?.runDisabled !== undefined
          ? { runDisabled: runState.runDisabled }
          : {}),
        ...(runState?.runDisabledReason
          ? { runDisabledReason: runState.runDisabledReason }
          : {}),
        configFields,
        ...(tableColumnSources ? { tableColumnSources } : {}),
        ...(tableColumnSources && options?.tableColumnScope !== undefined
          ? { tableColumnScope: options.tableColumnScope }
          : {}),
        ...(onAutoFillColumns ? { onAutoFillColumns } : {}),
        ...(node.operator_id === SCHEMA_BUILDER_OPERATOR_ID &&
        options?.onOperatorConfigChange
          ? {
              schemaBuilder: {
                config,
                onApply: (patch: Record<string, unknown>) =>
                  options.onOperatorConfigChange?.(node.id, patch),
              },
            }
          : {}),
        ...(configSections ? { configSections } : {}),
        ...(connectedInputPorts ? { connectedInputPorts } : {}),
        ...(secretInputs.length > 0 ? { secretInputs } : {}),
        ...(servicePortPrompts ? { servicePortPrompts } : {}),
        instancePlugGroups: groups,
        appendix,
      },
    );
  }

  return { cards, surfaces, specsByNode };
}

/** Build the same card a node would draw at the canvas origin. */
function freshOperatorCard(data: WorkflowNodeData, registry: NodeRegistry) {
  const { spec } = data;
  const listed = registry.nodes.some(
    (node) =>
      node.operator_id === spec.operator_id &&
      node.operator_version === spec.operator_version,
  );
  const nodes = listed ? registry.nodes : [...registry.nodes, spec];
  const { cards, surfaces } = buildOperatorCardsAndSurfaces(
    {
      ...emptyCanvasDocument(),
      name: "",
      nodes: [addNodeCommand("fresh-operator", data, { x: 0, y: 0 }).node],
    },
    { ...registry, nodes },
  );
  return { card: cards[0], surface: surfaces.get("fresh-operator") };
}

export function freshOperatorCardSize(
  spec: NodeSpec,
  registry: NodeRegistry,
): { readonly width: number; readonly height: number } {
  const { card } = freshOperatorCard(createWorkflowNodeData(spec), registry);
  if (!card) {
    return {
      width: DEFAULT_NODE_WIDTH,
      height: DEFAULT_NODE_PLACEMENT_HEIGHT,
    };
  }
  return {
    width: card.widthCells * CELL_SIZE,
    height: card.heightCells * CELL_SIZE,
  };
}

/** Put the chosen socket on the nearest point of the canvas lattice to the drop. */
export function placeOperatorAtPort({
  data,
  registry,
  portName,
  plugId,
  direction,
  drop,
  punched,
}: {
  data: WorkflowNodeData;
  registry: NodeRegistry;
  portName: string;
  plugId?: string;
  direction: Port["direction"];
  drop: WorldPoint;
  punched: boolean;
}) {
  const { card, surface } = freshOperatorCard(data, registry);
  const id = direction === "input" ? targetPortId(portName, plugId) : portName;
  const port = card?.ports.find(
    (port) => port.id === id && port.direction === direction,
  );
  if (
    !card ||
    !port ||
    (surface?.kind !== "operator" && surface?.kind !== "collection")
  )
    return null;
  const anchor = portAnchorCenter(card, port, punched);
  const { col, row } = cellOriginFromWorld({
    x: drop.x - anchor.x,
    y: drop.y - anchor.y,
  });
  const positioned = { ...card, col, row };
  return {
    card: positioned,
    surface,
    socket: portAnchorCenter(positioned, port, punched),
    position: cellToWorldOrigin(col, row),
    plugId,
    data,
  };
}

function serviceInputIsConnected(
  document: AuthoredGraphDocument,
  nodeId: string,
  portName: string,
): boolean {
  if (
    document.origins.some(
      (origin) => origin.to_node === nodeId && origin.to_port === portName,
    )
  ) {
    return true;
  }
  return document.edges.some(
    (edge) =>
      edge.enabled !== false &&
      edge.to_node === nodeId &&
      edge.to_port === portName,
  );
}

function pickEngineLabel(port: Port): string {
  const title = port.title?.trim();
  if (!title || title.toLowerCase() === "engine") return "Pick engine";
  return `Pick ${title}`;
}

function servicePortPromptsFor(
  nodeId: string,
  spec: NodeSpec,
  document: AuthoredGraphDocument,
  registry: NodeRegistry,
  settingsHref: string | undefined,
): Readonly<Record<string, ServicePortPrompt>> | undefined {
  const prompts: Record<string, ServicePortPrompt> = {};
  for (const port of spec.inputs) {
    if (port.direction !== "input" || port.kind !== "service") continue;
    if (port.required === false) continue;
    if (serviceInputIsConnected(document, nodeId, port.name)) continue;
    const visible = visibleEngineCandidates({
      port,
      registry,
      catalogNodes: registry.nodes,
    });
    if (visible.length === 0) {
      prompts[port.name] = {
        mode: "empty",
        label: "No engine enabled",
        title: "No engine enabled in this workspace",
        ...(settingsHref ? { settingsHref } : {}),
      };
      continue;
    }
    prompts[port.name] = {
      mode: "pick",
      label: pickEngineLabel(port),
    };
  }
  return Object.keys(prompts).length > 0 ? prompts : undefined;
}

function mutedPortCaption(
  port: CellPort,
  nodeId: string,
  spec: NodeSpec | undefined,
  nodes: readonly ProviderOutputNode[],
  edges: readonly ProviderOutputEdge[],
  origins: readonly ProviderOutputOrigin[],
  inputReasons: readonly { portName: string; message: string }[],
): string | undefined {
  if (!spec) return undefined;
  const currentNode: ProviderOutputNode = { id: nodeId, data: { spec } };
  if (port.direction === "output") {
    const sourcePort = spec.outputs.find(
      (candidate) => candidate.name === port.id,
    );
    if (!sourcePort) return undefined;
    const unsupported = unsupportedOutputForPort(
      sourcePort,
      currentNode,
      nodes,
      edges,
    );
    if (unsupported) return unsupportedOutputLabel(unsupported);
    const gated = gatedOutputForPort(sourcePort, currentNode, edges, origins);
    return gated ? gatedOutputLabel(gated) : undefined;
  }
  const name = port.portName ?? port.plug?.port ?? port.id;
  const upstreamReason = inputReasons.find(
    (reason) => reason.portName === name,
  )?.message;
  if (upstreamReason) return upstreamReason;
  const targetPort = findInputPort(spec, name);
  if (!targetPort) return undefined;
  const blocked = exclusiveInputReason(targetPort, currentNode, edges, origins);
  if (blocked) return exclusiveInputLabel(blocked);
  const unsupportedInput = unsupportedServiceInputForPort(
    targetPort,
    currentNode,
    nodes,
    edges,
    origins,
  );
  return unsupportedInput?.reason;
}

export function graphCommandsFromCellMoves(
  moves: readonly { cardId: string; col: number; row: number }[],
): GraphCommand[] {
  if (moves.length === 0) return [];
  return [
    {
      kind: "move_nodes",
      positions: moves.map(({ cardId, col, row }) => ({
        node_id: cardId,
        ...cellToWorldOrigin(col, row),
      })),
    },
  ];
}

/**
 * The layout a resize writes back. A dragged card snaps to whole cells, so its
 * pixels can still sit under the API's floors, and a stale saved appendix can
 * sit under its own: clamping through {@link serializeNodeLayout} is what keeps
 * every emitted `update_node_layout` inside `GraphNodeLayout`'s bounds.
 */
export function graphCommandsFromCellResize(
  commit: CellResizeCommit,
  existingLayout?: SavedNodeLayout | null,
): GraphCommand[] {
  const rawWidth = Number.isFinite(commit.widthCells)
    ? commit.widthCells * CELL_SIZE
    : existingLayout?.width != null && Number.isFinite(existingLayout.width)
      ? existingLayout.width
      : NODE_WIDTH_MIN;
  const rawBodyHeight = Number.isFinite(commit.heightCells)
    ? commit.heightCells * CELL_SIZE
    : existingLayout?.body_height != null &&
        Number.isFinite(existingLayout.body_height)
      ? existingLayout.body_height
      : BODY_HEIGHT_MIN;
  const rawAppendixHeight =
    existingLayout?.appendix_height != null &&
    Number.isFinite(existingLayout.appendix_height) &&
    existingLayout.appendix_height > 0
      ? existingLayout.appendix_height
      : undefined;
  const layout = serializeNodeLayout({
    width: rawWidth,
    bodyHeight: rawBodyHeight,
    appendixHeight: rawAppendixHeight,
  });
  return [
    {
      kind: "update_node_layout",
      node_id: commit.cardId,
      // A finite commit always clamps to something; this is the shape only.
      layout: layout ?? {
        width: NODE_WIDTH_MIN,
        body_height: BODY_HEIGHT_MIN,
        appendix_height: null,
      },
    },
  ];
}

export function graphCommandsFromCellDelete(
  cardIds: readonly string[],
  pipeIds: readonly string[],
): GraphCommand[] {
  const commands: GraphCommand[] = [];
  if (pipeIds.length > 0)
    commands.push({ kind: "remove_edges", edge_ids: pipeIds });
  if (cardIds.length > 0)
    commands.push({ kind: "remove_nodes", node_ids: cardIds });
  return commands;
}

export function graphCommandsFromCellConfigChange(
  cardId: string,
  fieldId: string,
  value: unknown,
): GraphCommand[] {
  return [
    {
      kind: "update_node_configuration",
      node_id: cardId,
      field: fieldId,
      value,
    },
  ];
}

/**
 * Hand a setting back to its typed value: drop every edge and origin that
 * fills `config.<fieldId>` on the node.
 */
export function graphCommandsFromConfigUnbind(
  document: Pick<AuthoredGraphDocument, "edges" | "origins">,
  cardId: string,
  fieldId: string,
): GraphCommand[] {
  const isTarget = (connection: { to_node: string; to_port: string }) =>
    connection.to_node === cardId &&
    configFieldOfPort(connection.to_port) === fieldId;
  const edgeIds = document.edges.filter(isTarget).map((edge) => edge.id);
  const originIds = document.origins
    .filter(isTarget)
    .map((origin) => origin.id);
  const commands: GraphCommand[] = [];
  if (edgeIds.length > 0)
    commands.push({ kind: "remove_edges", edge_ids: edgeIds });
  if (originIds.length > 0) {
    commands.push({ kind: "remove_origins", origin_ids: originIds });
  }
  return commands;
}

export function graphCommandsFromCellAddPlug(
  cardId: string,
  portName: string,
  existingPlugs: readonly { id: string; port: string }[],
): GraphCommand[] {
  const usedIds = new Set(existingPlugs.map((plug) => plug.id));
  const portPlugsCount = existingPlugs.filter(
    (plug) => plug.port === portName,
  ).length;
  let index = portPlugsCount + 1;
  let plugId = `${portName}-plug-${index}`;
  while (usedIds.has(plugId)) {
    index += 1;
    plugId = `${portName}-plug-${index}`;
  }
  return [
    {
      kind: "add_input_plug",
      node_id: cardId,
      plug: { id: plugId, port: portName },
    },
  ];
}

export function graphCommandsFromCellRemovePlug(
  cardId: string,
  portName: string,
  plugId: string,
): GraphCommand[] {
  const prefix = `${portName}${PLUG_SEPARATOR}`;
  const rawPlugId = plugId.startsWith(prefix)
    ? plugId.slice(prefix.length)
    : plugId;
  return [
    {
      kind: "remove_input_plug",
      node_id: cardId,
      plug_id: rawPlugId,
    },
  ];
}
