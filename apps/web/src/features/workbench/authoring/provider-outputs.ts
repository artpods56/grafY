import type { NodeSpec, Port } from "@/lib/api";

import { serviceContractKey } from "./service-contract-key";
import { portArtifactType, portIsService } from "./types";
import { findInputPort } from "./config-input-ports";

export interface UnsupportedProviderOutput {
  portName: string;
  providerTitle: string;
}

export interface GatedInputOutput {
  portName: string;
  inputPortName: string;
  inputTitle: string;
}

export interface ExclusiveBlockedInput {
  portName: string;
  activeInputTitle: string;
}

export interface UnsupportedServiceInput {
  portName: string;
  providerTitle: string;
  reason: string;
}

const EXTRACT_STRUCTURED = "extract.structured@1";

const IMAGE_FILE_TYPES = new Set([
  "file.png",
  "file.jpeg",
  "file.webp",
  "file.tiff",
  "file.bmp",
  // A `Preprocess image` step answers with one of these; it is image modality.
  "image.virtual_raster",
]);

/** The slice of a node this check reads. A workflow node satisfies it. */
export interface ProviderOutputNode {
  readonly id: string;
  readonly data: { readonly spec: NodeSpec };
}

/** The slice of an edge this check reads. A workflow edge satisfies it. */
export interface ProviderOutputEdge {
  readonly source: string;
  readonly target: string;
  readonly sourcePort: string;
  readonly targetPort: string;
  readonly data?: {
    readonly enabled?: boolean;
    /** Artifact type id arriving at the target after any conversion. */
    readonly artifactTypeId?: string;
  };
}

/**
 * The slice of an origin this check reads. `SavedGraphOrigin` satisfies it via
 * `value.artifact_type`; callers may also pass a slim `artifact` stand-in.
 */
export interface ProviderOutputOrigin {
  readonly to_node: string;
  readonly to_port: string;
  readonly value?: { readonly artifact_type: string };
  readonly artifact?: { readonly artifact_type: string };
}

function portWords(port: Port): string {
  const title = port.title?.trim();
  return title ? title : port.name.replaceAll("_", " ");
}

function inputPortConnected(
  nodeId: string,
  portName: string,
  edges: readonly ProviderOutputEdge[],
  origins: readonly ProviderOutputOrigin[],
): boolean {
  if (
    origins.some(
      (origin) => origin.to_node === nodeId && origin.to_port === portName,
    )
  ) {
    return true;
  }
  return edges.some(
    (edge) =>
      edge.data?.enabled !== false &&
      edge.target === nodeId &&
      edge.targetPort === portName,
  );
}

/** An optional consumer output the connected provider does not produce. */
export function unsupportedOutputForPort(
  port: Port,
  consumer: ProviderOutputNode,
  nodes: readonly ProviderOutputNode[],
  edges: readonly ProviderOutputEdge[],
): UnsupportedProviderOutput | null {
  const requirement = port.requires_service_feature;
  if (!requirement || port.direction !== "output") return null;

  const input = consumer.data.spec.inputs.find(
    (candidate) => candidate.name === requirement.input_port,
  );
  if (!input || !portIsService(input)) return null;
  const edge = edges.find(
    (candidate) =>
      candidate.data?.enabled !== false &&
      candidate.target === consumer.id &&
      candidate.targetPort === input.name,
  );
  if (!edge) return null;
  const provider = nodes.find((candidate) => candidate.id === edge.source);
  if (!provider) return null;
  const output = provider.data.spec.outputs.find(
    (candidate) => candidate.name === edge.sourcePort,
  );
  if (!output || !portIsService(output)) return null;

  const accepted = new Set(input.service_contracts?.map(serviceContractKey));
  const declaration = output.service_features?.find((entry) =>
    accepted.has(serviceContractKey(entry.contract)),
  );
  if (!declaration || declaration.features.includes(requirement.feature)) {
    return null;
  }
  return { portName: port.name, providerTitle: provider.data.spec.title };
}

export function unsupportedOutputLabel(
  unsupported: UnsupportedProviderOutput,
): string {
  return `Not produced by ${unsupported.providerTitle}`;
}

/** An optional output gated on an artifact input that is not connected yet. */
export function gatedOutputForPort(
  port: Port,
  consumer: ProviderOutputNode,
  edges: readonly ProviderOutputEdge[],
  origins: readonly ProviderOutputOrigin[] = [],
): GatedInputOutput | null {
  const requiredInput = port.requires_input;
  if (!requiredInput || port.direction !== "output") return null;

  const input = consumer.data.spec.inputs.find(
    (candidate) => candidate.name === requiredInput,
  );
  if (!input || portIsService(input)) return null;
  if (inputPortConnected(consumer.id, input.name, edges, origins)) {
    return null;
  }
  return {
    portName: port.name,
    inputPortName: input.name,
    inputTitle: portWords(input),
  };
}

export function gatedOutputLabel(gated: GatedInputOutput): string {
  return `Connect ${gated.inputTitle}`;
}

/** An optional input dimmed because another input in its exclusive group is connected. */
export function exclusiveInputReason(
  port: Port,
  node: ProviderOutputNode,
  edges: readonly ProviderOutputEdge[],
  origins: readonly ProviderOutputOrigin[] = [],
): ExclusiveBlockedInput | null {
  const group = port.exclusive_group;
  if (!group || port.direction !== "input") return null;
  if (inputPortConnected(node.id, port.name, edges, origins)) return null;

  for (const sibling of node.data.spec.inputs) {
    if (sibling.name === port.name || sibling.exclusive_group !== group) {
      continue;
    }
    if (inputPortConnected(node.id, sibling.name, edges, origins)) {
      return {
        portName: port.name,
        activeInputTitle: portWords(sibling),
      };
    }
  }
  return null;
}

export function exclusiveInputLabel(blocked: ExclusiveBlockedInput): string {
  return `Using ${blocked.activeInputTitle}`;
}

/**
 * An input modality the connected `extract.structured@1` provider cannot take.
 * Returns a caption for the wired `text` / `document` port on the consumer.
 */
export function unsupportedServiceInputForPort(
  port: Port,
  consumer: ProviderOutputNode,
  nodes: readonly ProviderOutputNode[],
  edges: readonly ProviderOutputEdge[],
  origins: readonly ProviderOutputOrigin[] = [],
): UnsupportedServiceInput | null {
  if (port.direction !== "input" || portIsService(port)) return null;
  if (port.name !== "text" && port.name !== "document") return null;

  const binding = connectedExtractStructuredProvider(consumer, nodes, edges);
  if (!binding) return null;

  const feedingType = artifactTypeFeedingPort(
    consumer.id,
    port.name,
    nodes,
    edges,
    origins,
  );
  if (!feedingType) return null;

  const { providerTitle, features } = binding;
  const textWired = inputPortConnected(consumer.id, "text", edges, origins);
  const documentWired = inputPortConnected(
    consumer.id,
    "document",
    edges,
    origins,
  );

  if (
    port.name === "document" &&
    textWired &&
    documentWired &&
    !features.includes("multimodal")
  ) {
    return {
      portName: port.name,
      providerTitle,
      reason: `Combined text + document not supported by ${providerTitle}`,
    };
  }

  if (port.name === "text" && !features.includes("text")) {
    return {
      portName: port.name,
      providerTitle,
      reason: `Text not supported by ${providerTitle}`,
    };
  }

  if (port.name === "document") {
    if (feedingType === "file.pdf" && !features.includes("pdf")) {
      return {
        portName: port.name,
        providerTitle,
        reason: `PDF not supported by ${providerTitle}`,
      };
    }
    if (isImageModality(feedingType) && !features.includes("image")) {
      return {
        portName: port.name,
        providerTitle,
        reason: `Images not supported by ${providerTitle}`,
      };
    }
  }

  return null;
}

function connectedExtractStructuredProvider(
  consumer: ProviderOutputNode,
  nodes: readonly ProviderOutputNode[],
  edges: readonly ProviderOutputEdge[],
): { providerTitle: string; features: readonly string[] } | null {
  for (const input of consumer.data.spec.inputs) {
    if (!portIsService(input)) continue;
    const acceptsExtract = (input.service_contracts ?? []).some(
      (contract) => serviceContractKey(contract) === EXTRACT_STRUCTURED,
    );
    if (!acceptsExtract) continue;

    const edge = edges.find(
      (candidate) =>
        candidate.data?.enabled !== false &&
        candidate.target === consumer.id &&
        candidate.targetPort === input.name,
    );
    if (!edge) continue;
    const provider = nodes.find((candidate) => candidate.id === edge.source);
    if (!provider) continue;
    const output = provider.data.spec.outputs.find(
      (candidate) => candidate.name === edge.sourcePort,
    );
    if (!output || !portIsService(output)) continue;

    const declaration = output.service_features?.find(
      (entry) => serviceContractKey(entry.contract) === EXTRACT_STRUCTURED,
    );
    if (!declaration) continue;
    return {
      providerTitle: provider.data.spec.title,
      features: declaration.features,
    };
  }
  return null;
}

function artifactTypeFeedingPort(
  nodeId: string,
  portName: string,
  nodes: readonly ProviderOutputNode[],
  edges: readonly ProviderOutputEdge[],
  origins: readonly ProviderOutputOrigin[],
): string | null {
  for (const origin of origins) {
    if (origin.to_node !== nodeId || origin.to_port !== portName) continue;
    const fromValue = origin.value?.artifact_type;
    if (fromValue) return stripSchemaVersion(fromValue);
    const fromArtifact = origin.artifact?.artifact_type;
    if (fromArtifact) return stripSchemaVersion(fromArtifact);
  }

  const edge = edges.find(
    (candidate) =>
      candidate.data?.enabled !== false &&
      candidate.target === nodeId &&
      candidate.targetPort === portName,
  );
  if (!edge) return null;
  if (edge.data?.artifactTypeId) {
    return stripSchemaVersion(edge.data.artifactTypeId);
  }

  const source = nodes.find((candidate) => candidate.id === edge.source);
  if (!source) return null;
  const sourcePort = source.data.spec.outputs.find(
    (candidate) => candidate.name === edge.sourcePort,
  );
  if (!sourcePort) return null;
  return portArtifactType(sourcePort)?.id ?? null;
}

function stripSchemaVersion(artifactType: string): string {
  const at = artifactType.lastIndexOf("@");
  if (at <= 0) return artifactType;
  const version = artifactType.slice(at + 1);
  if (/^\d+$/.test(version)) return artifactType.slice(0, at);
  return artifactType;
}

function isImageModality(artifactTypeId: string): boolean {
  return (
    artifactTypeId === "image.raster" || IMAGE_FILE_TYPES.has(artifactTypeId)
  );
}

/**
 * Why an input on `nodeId` cannot receive a result: the upstream provider or
 * unconnected input does not produce the wired output. Matches the run binder's
 * wording.
 */
export function notProducedInputReasons(
  nodeId: string,
  nodes: readonly ProviderOutputNode[],
  edges: readonly ProviderOutputEdge[],
  origins: readonly ProviderOutputOrigin[] = [],
): readonly { portName: string; message: string }[] {
  const node = nodes.find((candidate) => candidate.id === nodeId);
  if (!node) return [];

  const reasons: { portName: string; message: string }[] = [];
  for (const edge of edges) {
    if (edge.data?.enabled === false || edge.target !== nodeId) continue;

    const source = nodes.find((candidate) => candidate.id === edge.source);
    if (!source) continue;
    const sourcePort = source.data.spec.outputs.find(
      (port) => port.name === edge.sourcePort,
    );
    if (!sourcePort) continue;

    const targetPort = findInputPort(node.data.spec, edge.targetPort);
    const label = targetPort ? portWords(targetPort) : edge.targetPort;

    const unsupported = unsupportedOutputForPort(
      sourcePort,
      source,
      nodes,
      edges,
    );
    if (unsupported) {
      reasons.push({
        portName: edge.targetPort,
        message: `${label} are not produced by ${unsupported.providerTitle}`,
      });
      continue;
    }

    const gated = gatedOutputForPort(sourcePort, source, edges, origins);
    if (gated) {
      reasons.push({
        portName: edge.targetPort,
        message: `${label} is not produced because ${gated.inputTitle} is not connected`,
      });
    }
  }
  return reasons;
}
