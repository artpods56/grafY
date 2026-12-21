import { describe, expect, it } from "vitest";

import type { NodeSpec } from "@/lib/api";

import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
  taskFixture,
} from "../test-fixtures";

import { taskAssembly } from "./task-assembly";

const OCR = { id: "ocr.document", version: 1 };

function engine(operatorId: string, title: string): NodeSpec {
  return nodeSpecFixture({
    operator_id: operatorId,
    title,
    role: "provider",
    outputs: [
      servicePortFixture({
        name: "engine",
        direction: "output",
        service_contracts: [OCR],
      }),
    ],
  });
}

const nodes: NodeSpec[] = [
  nodeSpecFixture({
    operator_id: "ocr.read",
    title: "Read",
    inputs: [
      artifactPortFixture({ name: "document", direction: "input" }),
      servicePortFixture({
        name: "engine",
        direction: "input",
        service_contracts: [OCR],
      }),
    ],
    outputs: [artifactPortFixture({ name: "text", direction: "output" })],
  }),
  nodeSpecFixture({
    operator_id: "text.clean",
    title: "Clean",
    inputs: [
      artifactPortFixture({ name: "text", direction: "input" }),
      {
        ...artifactPortFixture({ name: "hint", direction: "input" }),
        required: false,
      },
    ],
    outputs: [artifactPortFixture({ name: "text", direction: "output" })],
  }),
  nodeSpecFixture({ operator_id: "text.other", title: "Other" }),
  engine("mistral.ocr", "Mistral"),
  engine("vllm.ocr", "vLLM"),
];

const task = taskFixture({
  operator_ids: ["ocr.read", "text.clean", "text.other"],
  assembly: ["ocr.read", "text.clean"],
  links: [
    {
      source: "ocr.read",
      source_port: "text",
      target: "text.clean",
      target_port: "text",
    },
  ],
});

describe("taskAssembly", () => {
  it("puts a file slot and an engine in front of the node that needs them", () => {
    const assembly = taskAssembly(task, nodes)!;
    expect(assembly.parts.map((part) => [part.key, part.kind])).toEqual([
      ["ocr.read:document", "file"],
      ["ocr.read:engine", "engine"],
      ["ocr.read", "node"],
      ["text.clean", "node"],
    ]);
    expect(assembly.wires).toEqual([
      {
        source: "ocr.read",
        sourcePort: "text",
        target: "text.clean",
        targetPort: "text",
      },
      {
        source: "ocr.read:document",
        sourcePort: "document",
        target: "ocr.read",
        targetPort: "document",
      },
      {
        source: "ocr.read:engine",
        sourcePort: "engine",
        target: "ocr.read",
        targetPort: "engine",
      },
    ]);
    expect(assembly.others.map((node) => node.operator_id)).toEqual([
      "text.other",
    ]);
  });

  it("runs on the first engine, or the one picked, and offers the rest", () => {
    const first = taskAssembly(task, nodes)!.parts[1]!;
    expect([first.title, first.alternatives.map((n) => n.title)]).toEqual([
      "Mistral",
      ["vLLM"],
    ]);
    const picked = taskAssembly(task, nodes, { "ocr.read:engine": "vllm.ocr" })!
      .parts[1]!;
    expect([picked.title, picked.alternatives.map((n) => n.title)]).toEqual([
      "vLLM",
      ["Mistral"],
    ]);
  });

  it("has none when the Task names no assembly or a node is not offered", () => {
    expect(taskAssembly(taskFixture(), nodes)).toBeNull();
    expect(
      taskAssembly(
        task,
        nodes.filter((node) => node.operator_id !== "text.clean"),
      ),
    ).toBeNull();
  });
});

it.each([true, false])(
  "uses the only visible version, legacy first %s",
  (legacyFirst) => {
    const current = nodeSpecFixture({
      operator_id: "ocr.read",
      operator_version: 2,
    });
    const legacy = { ...current, operator_version: 1, catalog_visible: false };
    const versions = legacyFirst ? [legacy, current] : [current, legacy];

    const result = taskAssembly(task, [...versions, ...nodes.slice(1)]);

    expect(result?.parts.find((part) => part.key === "ocr.read")?.spec).toBe(
      current,
    );
  },
);
