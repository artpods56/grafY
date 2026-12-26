import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import { artifactTypeKey } from "../artifacts/artifact-type-key";
import type { AuthoredGraphOrigin } from "./graph-document";
import {
  catalogNodeKey,
  downstreamCandidatesFromOutput,
  isCatalogNode,
  upstreamCandidatesFromInput,
  type ContextualRouteChoice,
} from "./node-catalog";
import {
  supportsMappedOutputs,
  type PortMeta,
  type WorkflowEdge,
} from "./types";

/** One edge of the node being swapped, seen from the node at its other end. */
export interface SwapLink {
  readonly edge: WorkflowEdge;
  /** The swapped node's end: an input the peer feeds, or an output feeding it. */
  readonly end: "input" | "output";
  readonly peerPort: Port;
  readonly peerSpec?: NodeSpec;
  readonly peerMeta: PortMeta;
}

/** A node that can take the swapped node's place and keep every connection. */
export interface SwapCandidate {
  readonly spec: NodeSpec;
  /** How each link lands on the new node, in the order of the links given. */
  readonly links: readonly {
    readonly link: SwapLink;
    readonly choice: ContextualRouteChoice;
  }[];
  /** Which new input each artifact fed to the old node lands on. */
  readonly origins: readonly {
    readonly origin: AuthoredGraphOrigin;
    readonly port: string;
  }[];
}

/**
 * The catalog nodes that could replace `spec` without dropping a connection:
 * each link finds a compatible port on the new node, no input is fed twice,
 * and each artifact fed to the old node finds an input of the same type.
 * A node with no connections has nothing to keep, so nothing is offered.
 */
export function swapCandidates({
  spec,
  links,
  origins,
  registry,
  nodes,
}: {
  spec: NodeSpec;
  links: readonly SwapLink[];
  origins: readonly AuthoredGraphOrigin[];
  registry: NodeRegistry;
  nodes: readonly NodeSpec[];
}): SwapCandidate[] {
  if (links.length === 0 && origins.length === 0) return [];
  const choicesByLink = links.map((link) => {
    const found =
      link.end === "input"
        ? downstreamCandidatesFromOutput({
            sourcePort: {
              ...link.peerPort,
              shape: link.peerMeta.shape,
              direction: "output",
            },
            sourceMeta: link.peerMeta,
            sourceFeed: link.peerMeta.feed ?? null,
            registry,
            nodes,
          })
        : upstreamCandidatesFromInput({
            targetPort: { ...link.peerPort, direction: "input" },
            targetMeta: link.peerMeta,
            targetSpec: link.peerSpec,
            registry,
            nodes,
          });
    return new Map(found.map((c) => [catalogNodeKey(c.spec), c.choices]));
  });
  const oldInputs = new Map(spec.inputs.map((port) => [port.name, port]));
  const candidates: SwapCandidate[] = [];
  for (const next of nodes) {
    if (!isCatalogNode(next)) continue;
    const key = catalogNodeKey(next);
    if (key === catalogNodeKey(spec)) continue;
    const fedInputs = new Set<string>();
    const landed: SwapCandidate["links"][number][] = [];
    for (const [index, link] of links.entries()) {
      const choice = choicesByLink[index]
        ?.get(key)
        ?.find(
          (option) =>
            link.end === "output" ||
            option.usesInstancePlug ||
            !fedInputs.has(option.candidatePort.name),
        );
      if (!choice) break;
      if (link.end === "input" && !choice.usesInstancePlug)
        fedInputs.add(choice.candidatePort.name);
      landed.push({ link, choice });
    }
    if (landed.length < links.length) continue;
    const fed: SwapCandidate["origins"][number][] = [];
    for (const origin of origins) {
      const type = oldInputs.get(origin.to_port)?.artifact_type;
      const port =
        type &&
        next.inputs.find(
          (input) =>
            input.artifact_type &&
            (origin.collection_mode !== "map" ||
              supportsMappedOutputs(next, input.name)) &&
            !fedInputs.has(input.name) &&
            artifactTypeKey(input.artifact_type) === artifactTypeKey(type),
        );
      if (!port) break;
      fedInputs.add(port.name);
      fed.push({ origin, port: port.name });
    }
    if (fed.length < origins.length) continue;
    candidates.push({ spec: next, links: landed, origins: fed });
  }
  return candidates;
}
