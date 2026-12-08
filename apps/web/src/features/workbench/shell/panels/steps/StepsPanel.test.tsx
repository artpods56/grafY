import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("../../../artifacts/use-graph-outputs", () => ({
  useInstanceOutputs: ({ nodeId }: { nodeId: string }) => ({
    outputs:
      nodeId === "read"
        ? [
            {
              port: "text",
              value: {},
              artifactType: "scalar.text",
              schemaVersion: 1,
              count: 200,
              isList: true,
              single: null,
            },
          ]
        : [],
    createdAt: null,
    loading: false,
    error: null,
  }),
}));

import type { NodeRegistry } from "@/lib/api";

import type { PanelContext, StepsPanelContext } from "../panel-module";

import { StatusChip } from "./StatusChip";
import { StepsPanel } from "./StepsPanel";
import { stepsModel } from "./steps-model";

const noop = () => undefined;

function context(steps: StepsPanelContext | undefined): PanelContext {
  return {
    workspaceId: "w",
    projectId: "p",
    graphId: "g",
    nodeTitles: {},
    registry: {
      artifact_types: [
        { key: { id: "scalar.text", schema_version: 1 }, title: "Text" },
      ],
    } as unknown as NodeRegistry,
    canSave: true,
    refreshToken: 0,
    steps,
  };
}

function stepsContext(model: StepsPanelContext["model"]): StepsPanelContext {
  return {
    model,
    canEdit: true,
    canStart: true,
    outputTitleOf: (_, port) => (port === "text" ? "Transcription" : port),
    onShowStep: noop,
    onAttention: noop,
    onRunStep: noop,
    onOpenLarge: noop,
    onPickEngine: noop,
    onAddKey: noop,
    onRetryFailed: noop,
    onShowRuns: noop,
    onOpenCall: noop,
    removeConfirm: () => null,
    onRemoveFromList: noop,
    onPlaceOutput: noop,
    onSaveOutput: noop,
    onAddStep: noop,
    onAddFiles: noop,
  };
}

describe("StepsPanel", () => {
  it("says outputs appear later on a draft", () => {
    const html = renderToStaticMarkup(
      <StepsPanel {...context(undefined)} projectId={null} />,
    );
    expect(html).toContain("Outputs appear once a step has run.");
  });

  it("offers Add a step and Add files on an empty Graph", () => {
    const model = stepsModel({
      nodes: [],
      edges: [],
      states: {},
      keys: {},
      blocked: [],
    });
    const html = renderToStaticMarkup(
      <StepsPanel {...context(stepsContext(model))} />,
    );
    expect(html).toContain("No steps yet.");
    expect(html).toContain("Add step");
    expect(html).toContain("Add files");
  });

  it("puts Needs attention first, then the steps and their outputs", () => {
    const model = stepsModel({
      nodes: [
        {
          id: "read",
          title: "Read document",
          operatorId: "mistral.ocr",
          kind: "step",
          position: { x: 0, y: 0 },
        },
      ],
      edges: [],
      states: {
        read: {
          state: "failed",
          lastResultFingerprint: "f",
          errorCode: "items_failed",
          errorDetail: { count: 2, total: 200, attempted: 200, first: 56 },
        },
      },
      keys: {},
      blocked: [],
      canRemoveItem: () => true,
    });
    const html = renderToStaticMarkup(
      <StepsPanel {...context(stepsContext(model))} />,
    );
    expect(html.indexOf("Needs attention")).toBeLessThan(
      html.indexOf('data-step-row="read"'),
    );
    expect(html).toContain("Retry failed pages");
    expect(html).toContain("Remove from the list");
    expect(html).toContain("1 step");
    expect(html).toContain("1 failed");
    expect(html).toContain("Transcription");
    expect(html).toContain("Text");
    expect(html).toContain("200 pages");
    expect(html).toContain("From an earlier version of this step");
    expect(html).toContain("Place on canvas");
    expect(html).toContain('data-flow-mark="step:failed"');
    expect(html).toContain("data-steps-footer");
    // A type label, never the raw type key.
    expect(html).not.toContain("scalar.text@1");
  });

  it("draws the DAG spine between connected steps and hides filter tabs when healthy", () => {
    const model = stepsModel({
      nodes: [
        {
          id: "first",
          title: "Read document",
          operatorId: "mistral.ocr",
          kind: "step",
          position: { x: 0, y: 0 },
        },
        {
          id: "second",
          title: "Draw boxes",
          operatorId: "image.draw",
          kind: "step",
          position: { x: 200, y: 0 },
        },
      ],
      edges: [{ source: "first", target: "second", enabled: true }],
      states: {
        first: { state: "fresh", lastResultFingerprint: "a" },
        second: { state: "fresh", lastResultFingerprint: "b" },
      },
      keys: {},
      blocked: [],
    });
    const html = renderToStaticMarkup(
      <StepsPanel {...context(stepsContext(model))} />,
    );
    expect(html).not.toContain('role="tablist"');
    expect(html).toContain('data-flow-mark="step:upToDate"');
    expect(html).toContain("below");
    expect(html).toContain("above");
    expect(html).toContain("2 steps");
  });
});

describe("StatusChip", () => {
  it("shows a word beside its dot", () => {
    const html = renderToStaticMarkup(<StatusChip chip="outOfDate" />);
    expect(html).toContain("Out of date");
    expect(html).toContain('data-status-chip="outOfDate"');
  });
});
