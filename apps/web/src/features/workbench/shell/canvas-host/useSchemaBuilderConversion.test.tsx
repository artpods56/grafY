// @vitest-environment jsdom

import * as React from "react";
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
  GraphCommand,
} from "../../authoring/graph-document";
import {
  addNodeCommand,
  reduceWorkbenchAuthoringState,
} from "../../authoring/graph-document-adapter";
import { createWorkflowNodeData } from "../../authoring/types";
import { useCanvasSelection } from "../../authoring/workbench-canvas-selection";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { ConvertSchemaBuilderDialog } from "../dialogs/ConvertSchemaBuilderDialog";
import { createNoticeManager, NoticeHost } from "../notices/NoticeHost";
import { useSchemaBuilderConversion } from "./useSchemaBuilderConversion";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
  fetchPayload: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  createArtifact: api.createArtifact,
  fetchArtifactJsonPayload: api.fetchPayload,
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

describe("Schema Builder conversion on the canvas", () => {
  async function mount(secondCard = false) {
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
      views: [],
      nodes: secondCard
        ? [
            original,
            {
              ...original,
              id: "card-2",
              selected: false,
              position: { x: 400, y: 600 },
            },
          ]
        : [original],
      bindings: [],
      edges: [],
      annotations: [],
    };
    const object = {
      type: "object",
      properties: { label: { type: "string", description: "Customer label" } },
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
    const toastManager = createNoticeManager();
    const host = document.createElement("div");
    document.body.append(host);
    const root = createRoot(host);
    let open: ReturnType<typeof useSchemaBuilderConversion>["open"] | undefined;
    let applyAuthoringCommands: (commands: readonly GraphCommand[]) => void;
    let setPresentation: React.Dispatch<
      React.SetStateAction<ArtifactViewerCanvasState>
    >;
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
      setPresentation = setViewers;
      applyAuthoringCommands = (commands) => {
        const result = reduceWorkbenchAuthoringState(
          { document: documentRef.current, nodeOverlays: {}, error: null },
          { kind: "apply_commands", commands },
        );
        if (result.error) throw new Error(result.error);
        documentRef.current = result.document;
        setDocument(result.document);
      };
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
        applyAuthoringCommands,
        commitArtifactViewers: (update) => {
          setViewers(update);
          return true;
        },
        selectOnly,
        onConverted: () => {},
        toastManager,
      });
      open = conversion.open;
      read = () => ({ document, viewers, selected: [...selected] });
      return (
        <>
          <button onClick={() => conversion.open(original.id)}>
            Open conversion
          </button>
          {secondCard && (
            <button onClick={() => conversion.open("card-2")}>
              Open second conversion
            </button>
          )}
          <ConvertSchemaBuilderDialog {...conversion.dialog} />
          <NoticeHost toastManager={toastManager} notices={[]} />
        </>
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

    await React.act(async () =>
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <Probe />
        </SWRConfig>,
      ),
    );
    return {
      graph,
      initialPresentation,
      read: () => read(),
      applyAuthoringCommands: applyAuthoringCommands!,
      setPresentation: setPresentation!,
      click,
      open: () => open,
      async unmount() {
        await React.act(async () => root.unmount());
        host.remove();
      },
    };
  }

  it("keeps nested schemas inline, rewires consumers, and restores the original with Undo", async () => {
    const { graph, initialPresentation, read, click, open, unmount } =
      await mount();
    try {
      const initialOpen = open();
      await click("Open conversion");
      await React.act(async () => vi.dynamicImportSettled());
      expect(open()).toBe(initialOpen);
      expect(document.body.textContent).toContain("customer");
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
      expect(converted.viewers.nodes).toEqual([]);
      expect(converted.document.origins).toEqual([]);
      expect(builder?.input_plugs).toEqual([]);
      expect(builder?.config?.fields).toMatchObject([
        {
          name: "customer",
          kind: "object",
          fields: [{ name: "label", description: "Customer label" }],
        },
        {
          name: "items",
          kind: "sequence",
          item_kind: "object",
          additional_properties: false,
        },
      ]);
      expect(api.createArtifact).not.toHaveBeenCalled();

      await click("Undo");
      expect(read().document).toEqual(graph);
      expect(read().viewers).toEqual(initialPresentation);
      expect(read().selected).toEqual([]);
    } finally {
      await unmount();
    }
  });

  it.each(["configuration", "output connection", "card link"])(
    "keeps the older builder when its %s changed after two conversions",
    async (edit) => {
      const { read, click, applyAuthoringCommands, setPresentation, unmount } =
        await mount(true);
      try {
        await click("Open conversion");
        await React.act(async () => vi.dynamicImportSettled());
        await click("Convert");
        const connection = read().document.edges[0]!;
        await click("Open second conversion");
        await React.act(async () => vi.dynamicImportSettled());
        await click("Convert");
        React.act(() => {
          if (edit === "configuration") {
            applyAuthoringCommands([
              {
                kind: "update_node_configuration",
                node_id: connection.from_node,
                field: "fields",
                value: [],
              },
            ]);
          } else if (edit === "output connection") {
            applyAuthoringCommands([
              {
                kind: "update_edge",
                edge_id: connection.id,
                update: { enabled: false },
              },
            ]);
          } else {
            setPresentation((viewers) => ({
              ...viewers,
              nodes: [
                {
                  id: "preview",
                  position: { x: 700, y: 200 },
                  data: { layout: null, mode: null },
                },
              ],
              edges: [
                {
                  id: "link",
                  source: connection.from_node,
                  target: "preview",
                  data: { sourcePortName: "json_schema" },
                },
              ],
            }));
          }
        });
        const edited = read();
        const olderUndo = document.querySelectorAll<HTMLButtonElement>(
          '[data-notice-kind="undo"] button',
        )[1]!;

        await React.act(async () => olderUndo.click());

        expect(read()).toEqual(edited);
        expect(
          document.querySelector('[data-notice-kind="error"]')?.textContent,
        ).toContain("The Schema Builder or its connections changed.");
      } finally {
        await unmount();
      }
    },
  );

  it("restores both source cards independently after two conversions", async () => {
    const { graph, read, click, unmount } = await mount(true);
    try {
      await click("Open conversion");
      await React.act(async () => vi.dynamicImportSettled());
      await click("Convert");

      await click("Open second conversion");
      await React.act(async () => vi.dynamicImportSettled());
      await click("Convert");

      const undo = [
        ...document.querySelectorAll<HTMLButtonElement>(
          "[data-notice-kind] button",
        ),
      ].filter((button) => button.textContent === "Undo");
      expect(undo).toHaveLength(2);
      expect(read().viewers.nodes).toEqual([]);

      await React.act(async () => undo[1]!.click());

      expect(read().viewers.nodes.map((node) => node.id)).toEqual(["card"]);
      expect(read().document.origins).toEqual(graph.origins);

      await React.act(async () => undo[0]!.click());

      expect(read().viewers.nodes.map((node) => node.id)).toEqual([
        "card",
        "card-2",
      ]);
      expect(read().document).toEqual(graph);
    } finally {
      await unmount();
    }
  });
});
