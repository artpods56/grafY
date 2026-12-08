import { describe, expect, it } from "vitest";

import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
} from "../test-fixtures";
import { swapCandidates, type SwapLink } from "./node-swap";
import { portMetaForPort } from "./types";

const contracts = [{ id: "ocr.document", version: 1 }] as const;

function provider(operatorId: string, title: string): NodeSpec {
  return nodeSpecFixture({
    operator_id: operatorId,
    role: "provider",
    title,
    outputs: [
      servicePortFixture({
        name: "ocr",
        direction: "output",
        service_contracts: contracts,
      }),
    ],
  });
}

function text(name: string, direction: Port["direction"]): Port {
  return artifactPortFixture({
    name,
    direction,
    artifact_type: { id: "scalar.text", schema_version: 1 },
  });
}

function registryOf(nodes: NodeSpec[]): NodeRegistry {
  return {
    areas: [],
    tasks: [],
    packs: [],
    plugins: [],
    artifact_types: [
      {
        key: { id: "scalar.text", schema_version: 1 },
        title: "Text",
        preview_kind: "text",
        bundle: { format: "inline-json", version: 1 },
        payload_schema: {},
        field_projections: [],
      },
    ],
    artifact_conversions: [],
    nodes,
  };
}

describe("swapCandidates", () => {
  it("offers the other engines for a connected OCR engine, not itself", () => {
    const vision = provider("llm.vision_ocr", "Vision LLM OCR");
    const nodes = [
      vision,
      provider("mistral.ocr", "Mistral OCR"),
      provider("reducto.ocr", "Reducto"),
      nodeSpecFixture({ operator_id: "text.upper", title: "Uppercase" }),
    ];
    const engine = servicePortFixture({
      name: "engine",
      direction: "input",
      service_contracts: contracts,
    });
    const link: SwapLink = {
      edge: {
        id: "e1",
        source: "vision",
        sourcePort: "ocr",
        target: "ocr-node",
        targetPort: "engine",
      },
      end: "output",
      peerPort: engine,
      peerMeta: portMetaForPort(engine),
    };
    const found = swapCandidates({
      spec: vision,
      links: [link],
      origins: [],
      registry: registryOf(nodes),
      nodes,
    });
    expect(found.map(({ spec }) => spec.title)).toEqual([
      "Mistral OCR",
      "Reducto",
    ]);
    expect(found[0]?.links[0]?.choice.candidatePort.name).toBe("ocr");
  });

  it("never feeds one input twice and offers nothing for an unconnected node", () => {
    const one = nodeSpecFixture({
      operator_id: "text.one",
      title: "One input",
      inputs: [text("text", "input")],
    });
    const two = nodeSpecFixture({
      operator_id: "text.two",
      title: "Two inputs",
      inputs: [text("a", "input"), text("b", "input")],
    });
    const current = nodeSpecFixture({
      operator_id: "text.join",
      title: "Join",
      inputs: [text("left", "input"), text("right", "input")],
    });
    const nodes = [current, one, two];
    const source = text("out", "output");
    const links = ["left", "right"].map((port): SwapLink => ({
      edge: {
        id: port,
        source: `src-${port}`,
        sourcePort: "out",
        target: "join",
        targetPort: port,
      },
      end: "input",
      peerPort: source,
      peerMeta: portMetaForPort(source),
    }));
    const registry = registryOf(nodes);
    const found = swapCandidates({
      spec: current,
      links,
      origins: [],
      registry,
      nodes,
    });
    expect(found.map(({ spec }) => spec.title)).toEqual(["Two inputs"]);
    expect(
      found[0]?.links.map(({ choice }) => choice.candidatePort.name),
    ).toEqual(["a", "b"]);
    expect(
      swapCandidates({
        spec: current,
        links: [],
        origins: [],
        registry,
        nodes,
      }),
    ).toEqual([]);
  });
});
