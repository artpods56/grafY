// @vitest-environment jsdom
import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as pythonNodes from "@/lib/api/python-nodes";
import { nodeSpecFixture, artifactPortFixture } from "../../test-fixtures";
import {
  fixtureDocument,
  fixtureNode,
  richRegistry,
} from "../../cell-canvas/cell-config-fixtures.test-support";
import { buildOperatorCardsAndSurfaces } from "../../cell-canvas/cell-operator-adapter";
import { CellOperatorCard } from "../../cell-canvas/cards/CellOperatorCard";
import { targetPortId } from "../../cell-canvas/cell-adapter-shared";
import { createWorkflowNodeData } from "../types";
import { cellConnectionToWorkbenchConnection } from "../../shell/workbench-cell-canvas";
import { ADD_PYTHON_INPUT, PYTHON_OPERATOR } from "./python-input";
import { PythonContext } from "./use-python-authoring";
import { CodeArea } from "./CodeArea";
import { PythonLineageHelp } from "./PythonEditor";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const code = "def run(text: str) -> str:\n    return text\n";
const spec = nodeSpecFixture({
  operator_id: PYTHON_OPERATOR,
  inputs: [artifactPortFixture({ name: "text", direction: "input" })],
});
const documentModel = fixtureDocument([
  fixtureNode("node", spec, { code, code_sha256: "hash" }),
]);
const { cards, surfaces } = buildOperatorCardsAndSurfaces(documentModel, {
  ...richRegistry,
  nodes: [spec],
});
const surface = surfaces.get("node");
if (surface?.kind !== "operator") throw new Error("Missing Python card");
const cardProps = { card: cards[0]!, surface, selected: true, dragging: false };
const session = {
  workspaceId: "ws",
  projectId: "project",
  observed: { observed_sequence: 4, observed_room_epoch: "epoch" },
  catalog: null,
  editable: true,
  addInput: vi.fn(),
  hold: vi.fn(),
  refresh: vi.fn(),
};
let root: ReturnType<typeof createRoot>;
function mount(element: React.ReactNode) {
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  React.act(() => root.render(element));
  return host;
}

afterEach(() => {
  if (root) React.act(() => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

it("draws an extra drop target after the inputs without creating a real port", () => {
  const html = renderToStaticMarkup(<CellOperatorCard {...cardProps} />);

  expect(html).toContain("+ Add input");
  expect(html).toContain("Save this Project");
  expect(html).toContain(`data-port-id="${ADD_PYTHON_INPUT}"`);
  expect(cards[0]!.ports.map((port) => port.id)).toEqual([
    "text",
    ADD_PYTHON_INPUT,
  ]);
  expect(spec.inputs).toHaveLength(1);
  expect(targetPortId(ADD_PYTHON_INPUT, null)).not.toBe(ADD_PYTHON_INPUT);
  expect(targetPortId("python", "add-input")).not.toBe(ADD_PYTHON_INPUT);
});

it("converts a wire to the synthetic target into a Python action, never an ordinary edge", () => {
  const output = artifactPortFixture({ name: "table", direction: "output" });
  const source = nodeSpecFixture({ operator_id: "table", outputs: [output] });
  const nodes = [source, spec].map((item) => ({
    id: item.operator_id,
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(item),
  }));

  const connection = cellConnectionToWorkbenchConnection(nodes, [], {
    sourceCardId: "table",
    sourcePortId: "table",
    targetCardId: PYTHON_OPERATOR,
    targetPortId: ADD_PYTHON_INPUT,
  });

  expect(connection).toEqual({
    kind: "python-input",
    source: "table",
    sourcePort: "table",
    target: PYTHON_OPERATOR,
  });
});

it("keeps a blurred draft mounted when the camera requests a summary", () => {
  const card = (mode: "full" | "summary") => (
    <PythonContext.Provider value={session}>
      <CellOperatorCard {...cardProps} configMode={mode} />
    </PythonContext.Provider>
  );
  const host = mount(card("full"));
  const textarea = host.querySelector("textarea")!;
  const setter = Object.getOwnPropertyDescriptor(
    HTMLTextAreaElement.prototype,
    "value",
  )!.set!;

  React.act(() => {
    setter.call(textarea, "draft");
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  });
  React.act(() => root.render(card("summary")));

  expect(host.querySelector("textarea")).toBe(textarea);
  expect(textarea.value).toBe("draft");
  expect(host.textContent).toContain("Unapplied changes");
});

it("contains editor keys and supports indentation and the Apply shortcut", () => {
  const apply = vi.fn();
  const edit = vi.fn();
  const leaked = vi.fn();
  const host = mount(
    <div onKeyDown={leaked} onKeyPress={leaked} onKeyUp={leaked}>
      <CodeArea
        code={code}
        onApply={apply}
        onEdit={edit}
        compact
        readOnly={false}
        invalid={false}
      />
    </div>,
  );
  const textarea = host.querySelector("textarea")!;
  textarea.setSelectionRange(0, 0);

  React.act(() => {
    for (const key of ["Delete", "Backspace", "f", " ", "Tab", "Enter"]) {
      for (const type of ["keydown", "keypress", "keyup"]) {
        textarea.dispatchEvent(
          new KeyboardEvent(type, {
            bubbles: true,
            cancelable: true,
            key,
            charCode: 70,
            ctrlKey: key === "Enter",
          }),
        );
      }
    }
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", {
        bubbles: true,
        key: "Tab",
        shiftKey: true,
      }),
    );
  });

  expect(leaked).not.toHaveBeenCalled();
  expect(apply).toHaveBeenCalledOnce();
  expect(edit.mock.calls).toEqual([["    " + code], [code]]);
});

it("shows a stale signature after preview finds only the saved ports changed", async () => {
  const sha256 =
    "9738924219af40a4c9ecdfdc747c8413c47e33655a10612e0f885baa4def1af4";
  const declared = {
    artifact_type: { id: "scalar.text", schema_version: 1 },
    shape: "one",
    required: true,
  } as const;
  const ports = {
    inputs: [{ ...declared, name: "text" }],
    outputs: [{ ...declared, name: "result" }],
  };
  const dynamic = nodeSpecFixture({
    operator_id: PYTHON_OPERATOR,
    dynamic_ports_config_field: "ports",
  });
  const model = fixtureDocument([
    fixtureNode("node", dynamic, {
      code,
      code_sha256: sha256,
      ports: { ...ports, outputs: [{ ...declared, name: "tampered" }] },
    }),
  ]);
  const built = buildOperatorCardsAndSurfaces(model, {
    ...richRegistry,
    nodes: [dynamic],
  });
  const python = built.surfaces.get("node");
  if (python?.kind !== "operator") throw new Error("Missing Python card");
  vi.spyOn(pythonNodes, "previewPythonCode").mockResolvedValue({
    code_sha256: sha256,
    valid: true,
    diagnostics: [],
    ports,
    sequence: 4,
    room_epoch: "epoch",
    diff: {
      added_inputs: [],
      removed_inputs: [],
      added_outputs: ["result"],
      removed_outputs: ["tampered"],
    },
  });
  const host = mount(
    <PythonContext.Provider value={session}>
      <CellOperatorCard
        {...cardProps}
        surface={python}
        card={built.cards[0]!}
      />
    </PythonContext.Provider>,
  );
  expect(host.textContent).not.toContain("Stale signature");
  const button = [...host.querySelectorAll("button")].find(
    (item) => item.textContent === "Preview",
  )!;

  await React.act(async () => button.click());

  expect(host.textContent).toContain("Valid signature");
  expect(host.textContent).toContain("Stale signature");
});

it("shows shared and differently named keys alongside row lineage examples", () => {
  const help = mount(<PythonLineageHelp />);

  const examples = help.querySelector("pre")?.textContent;

  expect(examples).toContain("lineage.identity");
  expect(examples).toContain("lineage.by_key");
  expect(examples).toContain('output="result", source="records"');
  expect(examples).toContain('on="id"');
  expect(examples).toContain('on=["id", "district"]');
  expect(examples).toContain('output_on=["id", "district"]');
  expect(examples).toContain('source_on=["number", "district"]');
  expect(examples).not.toContain("on=[(");
  expect(examples).toContain("lineage.explicit");
  expect(examples).toContain("pairs=[(0, 0)]");
});

it("explains how to disambiguate column names and preserve leading zeros", () => {
  const help = mount(<PythonLineageHelp />);

  const text = help.textContent;

  expect(text).toContain("Duplicate titles");
  expect(text).toContain("another column’s title");
  expect(text).toContain('lineage.column_id("Code__2")');
  expect(text).toContain("equal-length lists");
  expect(text).toContain('By default, "001" and "1" are distinct');
  expect(text).toContain("strict_text=False");
});
