// @vitest-environment jsdom

import * as React from "react";
import { Toast } from "@base-ui/react/toast";
import { createRoot } from "react-dom/client";
import { SWRConfig } from "swr";
import { describe, expect, it, vi } from "vitest";

import type { ArtifactRef } from "@/lib/api";

import {
  type ArtifactViewerCanvasState,
  type ArtifactViewerNode,
} from "../../artifacts/artifact-viewer";
import type {
  AuthoredGraphDocument,
  AuthoredGraphOrigin,
} from "../../authoring/graph-document";
import {
  addNodeCommand,
  reduceWorkbenchAuthoringState,
} from "../../authoring/graph-document-adapter";
import { createWorkflowNodeData } from "../../authoring/types";
import { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { ConvertSchemaBuilderDialog } from "../dialogs/ConvertSchemaBuilderDialog";
import { GlobalIssueToastList } from "../GlobalIssueToastList";
import { useSchemaBuilderConversion } from "./useSchemaBuilderConversion";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  fetchPayload: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  createArtifact: api.createArtifact,
  fetchArtifactJsonPayload: api.fetchPayload,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("Schema Builder conversion on the canvas", () => {
  it("places nested schemas, rewires both endpoints, and restores the original with Undo", async () => {
    const artifact: ArtifactRef = {
      artifact_id: "schema",
      artifact_type: "json.schema",
      schema_version: 1,
    };
    const type = { id: "json.schema", schema_version: 1 };
    const spec = nodeSpecFixture({
      operator_id: "schema.builder",
      title: "Schema Builder",
      inputs: [
        artifactPortFixture({
          name: "schemas",
          direction: "input",
          artifact_type: type,
          instance_plugs: true,
          variadic: true,
        }),
      ],
      outputs: [
        artifactPortFixture({
          name: "json_schema",
          direction: "output",
          artifact_type: type,
        }),
      ],
    });
    const recipient = nodeSpecFixture({
      operator_id: "consume",
      inputs: [
        artifactPortFixture({
          name: "answer",
          direction: "input",
          artifact_type: type,
        }),
      ],
    });
    const original: ArtifactViewerNode = {
      id: "card",
      selected: true,
      position: { x: 400, y: 200 },
      data: {
        artifactRef: artifact,
        layout: { width: 325, bodyHeight: 225 },
        mode: null,
        title: "Original format",
      },
    };
    const origin: AuthoredGraphOrigin = {
      id: "original-origin",
      value: artifact,
      source_card_ids: [original.id],
      to_node: "recipient",
      to_port: "answer",
      to_plug: null,
      conversion_path: [],
      collection_mode: "direct",
    };
    const graph: AuthoredGraphDocument = {
      name: "Graph",
      nodes: [
        addNodeCommand("recipient", createWorkflowNodeData(recipient), {
          x: 900,
          y: 200,
        }).node,
      ],
      edges: [],
      origins: [origin],
      agents: [],
    };
    const initialPresentation: ArtifactViewerCanvasState = {
      nodes: [original],
      bindings: [],
      edges: [],
      annotations: [],
    };
    const object = {
      type: "object",
      properties: { label: { type: "string", enum: ["A", "B"] } },
    };
    const listItem = {
      type: "object",
      additionalProperties: false,
      properties: {},
    };
    api.fetchPayload.mockResolvedValue({
      value: JSON.stringify({
        type: "object",
        properties: {
          customer: object,
          items: { type: "array", items: listItem },
        },
      }),
    });
    api.createArtifact
      .mockResolvedValueOnce({ ...artifact, artifact_id: "customer-schema" })
      .mockResolvedValueOnce({ ...artifact, artifact_id: "item-schema" });

    const toastManager = Toast.createToastManager();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let read = () => ({
      document: graph,
      viewers: initialPresentation,
      selected: [] as string[],
    });
    function Probe() {
      const [document, setDocument] = React.useState(graph);
      const [viewers, setViewers] = React.useState(initialPresentation);
      const [selected, setSelected] = React.useState<ReadonlySet<string>>(
        new Set(["recipient"]),
      );
      const [, setSelectedEdges] = React.useState<ReadonlySet<string>>(
        new Set(),
      );
      const documentRef = React.useRef(document);
      const viewersRef = React.useRef(viewers);
      const enabled = React.useRef(true);
      const target = React.useRef({
        kind: "draft" as const,
        sessionId: "draft",
      });
      React.useLayoutEffect(() => {
        viewersRef.current = viewers;
      }, [viewers]);
      const { selectOnly } = useCanvasSelection({
        setArtifactViewers: setViewers,
        setSelectedNodeIdSet: setSelected,
        setSelectedEdgeIdSet: setSelectedEdges,
      });
      const conversion = useSchemaBuilderConversion({
        workspaceId: "ws",
        spec,
        document,
        authoredDocumentRef: documentRef,
        artifactViewers: viewers,
        artifactViewersRef: viewersRef,
        localAuthoringEnabled: true,
        localAuthoringEnabledRef: enabled,
        canvasTargetRef: target,
        applyAuthoringCommands: (commands) => {
          const result = reduceWorkbenchAuthoringState(
            { document: documentRef.current, nodeOverlays: {}, error: null },
            { kind: "apply_commands", commands },
          );
          if (result.error) throw new Error(result.error);
          documentRef.current = result.document;
          setDocument(result.document);
        },
        commitArtifactViewers: (update) => {
          setViewers(update);
          return true;
        },
        selectOnly,
        onConverted: () => {},
        toastManager,
      });
      read = () => ({ document, viewers, selected: [...selected] });
      return (
        <Toast.Provider toastManager={toastManager} timeout={0}>
          <button onClick={() => conversion.open(original.id)}>
            Open conversion
          </button>
          <ConvertSchemaBuilderDialog {...conversion.dialog} />
          <GlobalIssueToastList issues={[]} onDismiss={() => {}} />
        </Toast.Provider>
      );
    }
    const click = async (label: string) =>
      React.act(async () => {
        const button = Array.from(
          document.body.querySelectorAll("button"),
        ).find((item) => item.textContent === label);
        if (!button) throw new Error(`Missing ${label}`);
        button.click();
      });

    try {
      await React.act(async () =>
        root.render(
          <SWRConfig value={{ provider: () => new Map() }}>
            <Probe />
          </SWRConfig>,
        ),
      );
      await click("Open conversion");
      expect(document.body.textContent).toContain("Child schema cards");
      expect(document.body.textContent).toContain("consume → answer");
      await click("Convert");

      const converted = read();
      const builder = converted.document.nodes.find(
        (node) => node.operator_id === "schema.builder",
      );
      expect(builder?.position).toEqual({ x: 400, y: 200 });
      expect(converted.selected).toEqual([builder?.id]);
      expect(converted.document.edges).toMatchObject([
        {
          from_node: builder?.id,
          from_port: "json_schema",
          to_node: "recipient",
          to_port: "answer",
          enabled: true,
        },
      ]);
      expect(
        converted.viewers.nodes.map(({ position, data, selected }) => [
          position,
          data.title,
          selected,
        ]),
      ).toEqual([
        [{ x: 100, y: 200 }, "customer", false],
        [{ x: 100, y: 375 }, "items", false],
      ]);
      expect(converted.document.origins).toMatchObject([
        {
          to_node: builder?.id,
          to_port: "schemas",
          to_plug: builder?.input_plugs[0]?.id,
          value: { artifact_id: "customer-schema" },
          source_card_ids: [converted.viewers.nodes[0]?.id],
        },
        {
          to_node: builder?.id,
          to_port: "schemas",
          to_plug: builder?.input_plugs[1]?.id,
          value: { artifact_id: "item-schema" },
          source_card_ids: [converted.viewers.nodes[1]?.id],
        },
      ]);
      expect(api.createArtifact.mock.calls).toEqual([
        [
          "ws",
          {
            artifact_type: "json.schema",
            schema_version: 1,
            payload: { value: JSON.stringify(object) },
            derived_from_artifact_id: "schema",
          },
        ],
        [
          "ws",
          {
            artifact_type: "json.schema",
            schema_version: 1,
            payload: { value: JSON.stringify(listItem) },
            derived_from_artifact_id: "schema",
          },
        ],
      ]);

      await click("Undo");
      expect(read().document).toEqual(graph);
      expect(read().viewers).toEqual(initialPresentation);
      expect(read().selected).toEqual([]);
    } finally {
      await React.act(async () => root.unmount());
      host.remove();
    }
  });
});
