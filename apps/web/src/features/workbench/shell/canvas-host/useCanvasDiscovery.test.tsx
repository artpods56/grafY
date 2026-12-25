// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";

import type { NodeRegistry } from "@/lib/api";

import type { ArtifactCardCanvasState } from "../../artifacts/card-presentation";
import type {
  AuthoredGraphDocument,
  GraphCommand,
} from "../../authoring/graph-document";
import type {
  ContextualCandidate,
  ContextualRouteChoice,
} from "../../authoring/node-catalog";
import { addNodeCommand } from "../../authoring/graph-document-adapter";
import { createWorkflowNodeData } from "../../authoring/types";
import { placeOperatorAtPort } from "../../cell-canvas/cell-operator-adapter";
import type {
  ContextualDiscoverySession,
  DiscoveryPlacement,
} from "../../cell-canvas/ContextualNodeDiscovery";
import { skeletonFitsOnCanvas } from "../../cell-canvas/discovery-slot";
import type { DiscoveryValueOption } from "../../cell-canvas/discovery-values";
import { artifactPortFixture, nodeSpecFixture } from "../../test-fixtures";
import { renderHook } from "../../test/renderHook";
import {
  useCanvasDiscovery,
  type UseCanvasDiscoveryInput,
} from "./useCanvasDiscovery";

const api = vi.hoisted(() => ({
  createArtifact: vi.fn(),
}));

vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  createArtifact: api.createArtifact,
}));

const outputPort = artifactPortFixture({
  name: "text",
  direction: "output",
  title: "Text",
});
const spec = nodeSpecFixture({
  operator_id: "text.echo",
  title: "Echo",
  inputs: [
    artifactPortFixture({ name: "text", direction: "input", title: "Text" }),
  ],
  outputs: [outputPort],
});

const registry: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  plugins: [],
  nodes: [spec],
  artifact_types: [
    {
      key: { id: "scalar.text", schema_version: 1 },
      title: "Text",
      preview_kind: "text",
      payload_schema: {},
      field_projections: [],
      bundle: { format: "inline-json", version: 1 },
    },
  ],
  artifact_conversions: [],
};

const choice: ContextualRouteChoice = {
  candidatePort: outputPort,
  route: { kind: "exact", conversionPath: [] },
  collectionMode: "direct",
  usesInstancePlug: false,
};
const candidate: ContextualCandidate = { spec, choices: [choice] };

const document: AuthoredGraphDocument = {
  name: "Graph",
  nodes: [],
  edges: [],
  origins: [],
  graphs: [],
  cards: [],
  bindings: [],
  notes: [],
  views: [],
};

const cards: ArtifactCardCanvasState = {
  nodes: [],
  edges: [],
  bindings: [],
  notes: [],
  views: [],
};

const textInput = {
  kind: "port" as const,
  portName: "text",
  direction: "input" as const,
  meta: {
    portName: "text",
    shape: "one" as const,
    direction: "input" as const,
    artifactTypeId: "scalar.text",
    schemaVersion: 1,
  },
};

function portSession(
  patch: Partial<ContextualDiscoverySession> = {},
): ContextualDiscoverySession {
  return {
    graphId: "graph-1",
    sourceNodeId: "source-card",
    sourceEndpoint: textInput,
    sourcePortTitle: "Text",
    direction: "upstream",
    slot: { col: 1, row: 2, widthCells: 8, heightCells: 4 },
    candidates: [],
    ...patch,
  };
}

function placement(): DiscoveryPlacement {
  const placed = placeOperatorAtPort({
    data: createWorkflowNodeData(spec),
    registry,
    portName: "text",
    direction: "output",
    drop: { x: 200, y: 100 },
    punched: false,
  });
  if (!placed) throw new Error("operator did not place");
  return placed;
}

function input(
  overrides: Partial<UseCanvasDiscoveryInput> = {},
): UseCanvasDiscoveryInput {
  return {
    workspaceId: "ws",
    openGraphId: "graph-1",
    registry,
    canEditProject: true,
    localAuthoringEnabled: true,
    localAuthoringEnabledRef: { current: true },
    running: false,
    nodes: [],
    nodesRef: { current: [] },
    edgesRef: { current: [] },
    authoredDocumentRef: { current: document },
    activeCardLayer: cards,
    cards: [],
    graphAtPoint: () => null,
    libraryItemsByArtifactId: new Map(),
    canvasTargetRef: {
      current: { kind: "draft", sessionId: "draft" },
    },
    contextualDiscovery: null,
    openContextualDiscovery: vi.fn(),
    closeContextualDiscovery: vi.fn(),
    addArtifactCard: vi.fn(() => "card"),
    setInlineEditingCardId: vi.fn(),
    applyAuthoringCommands: vi.fn(),
    canvasSelection: { selectOnly: vi.fn() },
    chooseProvider: vi.fn(),
    connectFromWireDrop: vi.fn(),
    setRunError: vi.fn(),
    clearRunError: vi.fn(),
    ...overrides,
  };
}

describe("useCanvasDiscovery", () => {
  it("keeps discovery available during a Run only on the current editable graph", async () => {
    const session = portSession();
    const shown = input({ contextualDiscovery: session });
    const { result, rerender } = await renderHook(
      (props: UseCanvasDiscoveryInput) => useCanvasDiscovery(props),
      input({ contextualDiscovery: session, running: true }),
    );

    expect(result.current.activeContextualDiscovery).toBe(session);

    await rerender({ ...shown, localAuthoringEnabled: false });
    expect(result.current.activeContextualDiscovery).toBeNull();

    await rerender(
      input({ contextualDiscovery: session, canEditProject: false }),
    );
    expect(result.current.activeContextualDiscovery).toBeNull();

    await rerender(
      input({ contextualDiscovery: session, openGraphId: "other-graph" }),
    );
    expect(result.current.activeContextualDiscovery).toBeNull();

    await rerender(shown);
    expect(result.current.activeContextualDiscovery).toBe(session);
  });

  it("exposes the prompted port and nothing else", async () => {
    const prompted = portSession({
      trigger: "port_prompt",
      sourceNodeId: "card-9",
      sourceEndpoint: { ...textInput, portName: "engine" },
    });
    const { result, rerender } = await renderHook(
      (props: UseCanvasDiscoveryInput) => useCanvasDiscovery(props),
      input({ contextualDiscovery: prompted }),
    );

    expect(result.current.activeServicePort).toEqual({
      cardId: "card-9",
      portId: "engine",
    });

    await rerender(
      input({ contextualDiscovery: portSession({ trigger: "drag" }) }),
    );
    expect(result.current.activeServicePort).toBeNull();

    await rerender(
      input({
        contextualDiscovery: portSession({
          trigger: "port_prompt",
          sourceEndpoint: { kind: "artifact-card" },
        }),
      }),
    );
    expect(result.current.activeServicePort).toBeNull();

    await rerender(input({ contextualDiscovery: prompted, running: true }));
    expect(result.current.activeServicePort).toEqual({
      cardId: "card-9",
      portId: "engine",
    });
  });

  it("sends a port prompt to the engine chooser and does not author a node", async () => {
    const props = input({
      running: true,
      contextualDiscovery: portSession({ trigger: "port_prompt" }),
    });
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );
    const placed = placement();

    result.current.confirmContextualDiscovery(candidate, choice, placed);

    expect(props.chooseProvider).toHaveBeenCalledTimes(1);
    expect(props.chooseProvider).toHaveBeenCalledWith(
      spec,
      choice,
      placed.position,
    );
    expect(props.applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("ignores a pending provider choice if local authoring is disabled", async () => {
    const props = input({
      running: true,
      localAuthoringEnabled: false,
      contextualDiscovery: portSession({ trigger: "port_prompt" }),
    });
    const { result } = await renderHook(useCanvasDiscovery, props);

    result.current.confirmContextualDiscovery(candidate, choice, placement());

    expect(props.chooseProvider).not.toHaveBeenCalled();
    expect(props.applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("connects an upstream service input through the wire-drop path and closes discovery", async () => {
    const props = input({
      contextualDiscovery: portSession({
        sourceNodeId: "consumer",
        sourceEndpoint: {
          kind: "port",
          portName: "engine",
          direction: "input",
          meta: {
            portName: "engine",
            shape: "one",
            direction: "input",
            serviceContracts: [{ id: "ocr.document", version: 1 }],
          },
        },
      }),
    });
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );
    const placed = placement();

    result.current.confirmContextualDiscovery(candidate, choice, placed);

    expect(props.connectFromWireDrop).toHaveBeenCalledTimes(1);
    expect(props.connectFromWireDrop).toHaveBeenCalledWith({
      consumerNodeId: "consumer",
      servicePortName: "engine",
      spec,
      choice,
      placedPosition: placed.position,
    });
    expect(props.closeContextualDiscovery).toHaveBeenCalledTimes(1);
    expect(props.applyAuthoringCommands).not.toHaveBeenCalled();
  });

  it("ignores a discovery session opened on a node", async () => {
    const props = input({
      contextualDiscovery: portSession({
        sourceEndpoint: { kind: "node" },
        trigger: "port_prompt",
      }),
    });
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.confirmContextualDiscovery(candidate, choice, placement());

    expect(props.chooseProvider).not.toHaveBeenCalled();
    expect(props.connectFromWireDrop).not.toHaveBeenCalled();
    expect(props.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(props.closeContextualDiscovery).not.toHaveBeenCalled();
  });

  it("drops a newly created value when the canvas changed before creation finished", async () => {
    const canvasTargetRef = {
      current: { kind: "draft" as const, sessionId: "draft-a" },
    };
    const props = input({
      canvasTargetRef,
      contextualDiscovery: portSession(),
    });
    let resolveCreated: (value: {
      artifact_id: string;
      artifact_type: string;
      schema_version: number;
      content_hash: null;
      created_at: string;
      derived_from_artifact_id: null;
    }) => void = () => {};
    api.createArtifact.mockReturnValue(
      new Promise((resolve) => {
        resolveCreated = resolve;
      }),
    );
    const option: DiscoveryValueOption = {
      kind: "new",
      key: "value:new:scalar.text@1",
      artifactType: { id: "scalar.text", schema_version: 1 },
      label: "New Text value",
      title: "Text",
    };
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.pickDiscoveryValue(option);
    expect(api.createArtifact).toHaveBeenCalledTimes(1);
    canvasTargetRef.current = { kind: "draft", sessionId: "draft-b" };
    resolveCreated({
      artifact_id: "created",
      artifact_type: "scalar.text",
      schema_version: 1,
      content_hash: null,
      created_at: "2026-01-01T00:00:00Z",
      derived_from_artifact_id: null,
    });
    await Promise.resolve();

    expect(props.addArtifactCard).not.toHaveBeenCalled();
    expect(props.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(props.setInlineEditingCardId).not.toHaveBeenCalled();
  });

  it("wires a newly created value into the input and opens it for editing", async () => {
    const consumer = {
      id: "source-card",
      position: { x: 0, y: 0 },
      data: createWorkflowNodeData(spec),
    };
    const props = input({
      running: true,
      nodesRef: { current: [consumer] },
      contextualDiscovery: portSession(),
    });
    const created = Promise.resolve({
      artifact_id: "created",
      artifact_type: "scalar.text",
      schema_version: 1,
      content_hash: null,
      created_at: "2026-01-01T00:00:00Z",
      derived_from_artifact_id: null,
    });
    api.createArtifact.mockReturnValue(created);
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.pickDiscoveryValue({
      kind: "new",
      key: "value:new:scalar.text@1",
      artifactType: { id: "scalar.text", schema_version: 1 },
      label: "New Text",
      title: "Text",
    });
    await created;
    await Promise.resolve();

    expect(props.applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const open = vi.mocked(props.setInlineEditingCardId).mock.calls[0]?.[0];
    if (typeof open !== "function") throw new Error("expected an updater");
    expect(open(null)).toBe("card");
    expect(open("already-open")).toBe("already-open");
  });

  it("aborts a delayed new value when an intervening edge fills the input", async () => {
    const consumer = {
      id: "source-card",
      type: "workflow" as const,
      position: { x: 0, y: 0 },
      data: createWorkflowNodeData(spec),
    };
    const edgesRef = {
      current: [] as UseCanvasDiscoveryInput["edgesRef"]["current"],
    };
    let resolveCreated: (value: {
      artifact_id: string;
      artifact_type: string;
      schema_version: number;
      content_hash: null;
      created_at: string;
      derived_from_artifact_id: null;
    }) => void = () => {};
    api.createArtifact.mockReturnValue(
      new Promise((resolve) => {
        resolveCreated = resolve;
      }),
    );
    const props = input({
      nodesRef: { current: [consumer] },
      edgesRef,
      contextualDiscovery: portSession(),
    });
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.pickDiscoveryValue({
      kind: "new",
      key: "value:new:scalar.text@1",
      artifactType: { id: "scalar.text", schema_version: 1 },
      label: "New Text",
      title: "Text",
    });
    edgesRef.current = [
      {
        id: "edge-peer",
        source: "peer-node",
        target: "source-card",
        sourcePort: "text",
        targetPort: "text",
        data: { enabled: true },
      },
    ] as unknown as UseCanvasDiscoveryInput["edgesRef"]["current"];
    resolveCreated({
      artifact_id: "created",
      artifact_type: "scalar.text",
      schema_version: 1,
      content_hash: null,
      created_at: "2026-01-01T00:00:00Z",
      derived_from_artifact_id: null,
    });
    await Promise.resolve();

    expect(props.addArtifactCard).not.toHaveBeenCalled();
    expect(props.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(props.setInlineEditingCardId).not.toHaveBeenCalled();
  });

  it("aborts a delayed new value when an intervening origin fills the input", async () => {
    const consumer = {
      id: "source-card",
      type: "workflow" as const,
      position: { x: 0, y: 0 },
      data: createWorkflowNodeData(spec),
    };
    const authoredDocumentRef = { current: document };
    let resolveCreated: (value: {
      artifact_id: string;
      artifact_type: string;
      schema_version: number;
      content_hash: null;
      created_at: string;
      derived_from_artifact_id: null;
    }) => void = () => {};
    api.createArtifact.mockReturnValue(
      new Promise((resolve) => {
        resolveCreated = resolve;
      }),
    );
    const props = input({
      nodesRef: { current: [consumer] },
      authoredDocumentRef,
      contextualDiscovery: portSession(),
    });
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.pickDiscoveryValue({
      kind: "new",
      key: "value:new:scalar.text@1",
      artifactType: { id: "scalar.text", schema_version: 1 },
      label: "New Text",
      title: "Text",
    });
    authoredDocumentRef.current = {
      ...document,
      origins: [
        {
          role: "constant",
          id: "origin-peer",
          to_node: "source-card",
          to_port: "text",
          to_plug: null,
          value: {
            artifact_id: "peer-art",
            artifact_type: "scalar.text",
            schema_version: 1,
            content_hash: null,
          },
          collection_mode: "direct",
          conversion_path: [],
          source_card_ids: ["peer-card"],
        },
      ],
    };
    resolveCreated({
      artifact_id: "created",
      artifact_type: "scalar.text",
      schema_version: 1,
      content_hash: null,
      created_at: "2026-01-01T00:00:00Z",
      derived_from_artifact_id: null,
    });
    await Promise.resolve();

    expect(props.addArtifactCard).not.toHaveBeenCalled();
    expect(props.applyAuthoringCommands).not.toHaveBeenCalled();
    expect(props.setInlineEditingCardId).not.toHaveBeenCalled();
  });

  it("creates a starter with its fields and lands it clear of other cards", async () => {
    const formatSpec = nodeSpecFixture({
      operator_id: "extract.structured",
      inputs: [
        artifactPortFixture({
          name: "json_schema",
          direction: "input",
          artifact_type: { id: "json.schema", schema_version: 1 },
        }),
      ],
      outputs: [],
    });
    const slot = { col: 20, row: 2, widthCells: 12, heightCells: 6 };
    const neighbour = { col: 18, row: 10, widthCells: 12, heightCells: 6 };
    const props = input({
      nodesRef: {
        current: [
          {
            id: "source-card",
            position: { x: 900, y: 0 },
            data: createWorkflowNodeData(formatSpec),
          },
        ],
      },
      cards: [neighbour],
      contextualDiscovery: portSession({
        slot,
        sourceEndpoint: {
          ...textInput,
          portName: "json_schema",
          meta: {
            ...textInput.meta,
            portName: "json_schema",
            artifactTypeId: "json.schema",
          },
        },
      }),
    });
    const created = Promise.resolve({
      artifact_id: "created",
      artifact_type: "json.schema",
      schema_version: 1,
      content_hash: null,
      created_at: "2026-01-01T00:00:00Z",
      derived_from_artifact_id: null,
    });
    api.createArtifact.mockClear();
    api.createArtifact.mockReturnValue(created);
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.pickDiscoveryValue({
      kind: "starter",
      key: "value:starter:named-entities",
      artifactType: { id: "json.schema", schema_version: 1 },
      label: "Named entities",
      title: "Named entities",
      payload: { value: '{"type":"object","title":"Named entities"}' },
    });
    await created;
    await Promise.resolve();

    expect(api.createArtifact).toHaveBeenCalledExactlyOnceWith(
      "ws",
      expect.objectContaining({
        payload: { value: '{"type":"object","title":"Named entities"}' },
      }),
    );
    const [, position, layout] = vi.mocked(props.addArtifactCard).mock
      .calls[0]!;
    expect(layout).toEqual({ width: 350, bodyHeight: 250 });
    const landed = {
      col: position.x / 25,
      row: position.y / 25,
      widthCells: 14,
      heightCells: 10,
    };
    expect(skeletonFitsOnCanvas(landed, [neighbour])).toBe(true);
  });

  it("reads the latest obstacle cards when a delayed creation finishes", async () => {
    const formatSpec = nodeSpecFixture({
      operator_id: "extract.structured",
      inputs: [
        artifactPortFixture({
          name: "json_schema",
          direction: "input",
          artifact_type: { id: "json.schema", schema_version: 1 },
        }),
      ],
      outputs: [],
    });
    const slot = { col: 20, row: 2, widthCells: 12, heightCells: 6 };
    let resolveCreated: (value: {
      artifact_id: string;
      artifact_type: string;
      schema_version: number;
      content_hash: null;
      created_at: string;
      derived_from_artifact_id: null;
    }) => void = () => {};
    api.createArtifact.mockReturnValue(
      new Promise((resolve) => {
        resolveCreated = resolve;
      }),
    );
    const baseProps = input({
      nodesRef: {
        current: [
          {
            id: "source-card",
            position: { x: 900, y: 0 },
            data: createWorkflowNodeData(formatSpec),
          },
        ],
      },
      cards: [],
      contextualDiscovery: portSession({
        slot,
        sourceEndpoint: {
          ...textInput,
          portName: "json_schema",
          meta: {
            ...textInput.meta,
            portName: "json_schema",
            artifactTypeId: "json.schema",
          },
        },
      }),
    });
    const { result, rerender } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      baseProps,
    );

    result.current.pickDiscoveryValue({
      kind: "starter",
      key: "value:starter:named-entities",
      artifactType: { id: "json.schema", schema_version: 1 },
      label: "Named entities",
      title: "Named entities",
      payload: { value: '{"type":"object","title":"Named entities"}' },
    });

    // While creation is pending, another card moves right onto the intended slot.
    const blocker = { col: 18, row: 2, widthCells: 14, heightCells: 10 };
    await rerender({ ...baseProps, cards: [blocker] });

    resolveCreated({
      artifact_id: "created",
      artifact_type: "json.schema",
      schema_version: 1,
      content_hash: null,
      created_at: "2026-01-01T00:00:00Z",
      derived_from_artifact_id: null,
    });
    await Promise.resolve();

    const [, position] = vi.mocked(baseProps.addArtifactCard).mock.calls[0]!;
    const landed = {
      col: position.x / 25,
      row: position.y / 25,
      widthCells: 14,
      heightCells: 10,
    };
    expect(skeletonFitsOnCanvas(landed, [blocker])).toBe(true);
  });

  // --- Make table under an extraction also copies the Answer format -----------

  const extractData = artifactPortFixture({
    name: "data",
    direction: "output",
    title: "Data",
  });
  const extractSpec = nodeSpecFixture({
    operator_id: "extract.structured",
    title: "Extract structured",
    inputs: [
      artifactPortFixture({ name: "text", direction: "input", title: "Text" }),
      artifactPortFixture({
        name: "json_schema",
        direction: "input",
        title: "Answer format",
      }),
    ],
    outputs: [extractData],
  });
  const makeDataInput = artifactPortFixture({
    name: "data",
    direction: "input",
    title: "Data",
  });
  const makeTableSpec = nodeSpecFixture({
    operator_id: "table.from_structured",
    title: "Make table",
    inputs: [
      makeDataInput,
      artifactPortFixture({
        name: "json_schema",
        direction: "input",
        title: "Answer format",
      }),
    ],
    outputs: [
      artifactPortFixture({
        name: "table",
        direction: "output",
        title: "Table",
      }),
    ],
  });
  const makeTableChoice: ContextualRouteChoice = {
    candidatePort: makeDataInput,
    route: { kind: "exact", conversionPath: [] },
    collectionMode: "direct",
    usesInstancePlug: false,
  };
  const makeTableCandidate: ContextualCandidate = {
    spec: makeTableSpec,
    choices: [makeTableChoice],
  };
  const extractNode = {
    id: "extract-1",
    position: { x: 0, y: 0 },
    data: createWorkflowNodeData(extractSpec),
  };

  function downstreamSession(): ContextualDiscoverySession {
    return portSession({
      sourceNodeId: "extract-1",
      sourceEndpoint: {
        kind: "port",
        portName: "data",
        direction: "output",
        meta: {
          portName: "data",
          shape: "one",
          direction: "output",
          artifactTypeId: "scalar.text",
          schemaVersion: 1,
        },
      },
      direction: "downstream",
    });
  }

  function makeTablePlacement(): DiscoveryPlacement {
    const placed = placeOperatorAtPort({
      data: createWorkflowNodeData(makeTableSpec),
      registry,
      portName: "data",
      direction: "input",
      drop: { x: 200, y: 100 },
      punched: false,
    });
    if (!placed) throw new Error("Make table did not place");
    return placed;
  }

  const formatEdge = {
    id: "edge-format",
    from_node: "builder-1",
    from_port: "schema",
    to_node: "extract-1",
    to_port: "json_schema",
    to_plug: null,
    enabled: true,
    collection_mode: "direct" as const,
    projection: null,
    conversion_path: [],
  };
  const formatOrigin = {
    id: "origin-format",
    to_node: "extract-1",
    to_port: "json_schema",
    to_plug: null,
    collection_mode: "direct" as const,
    conversion_path: [],
    role: "constant" as const,
    value: {
      artifact_id: "artifact-format",
      artifact_type: "json.schema",
      schema_version: 1,
      content_hash: null,
    },
  };

  function confirmMakeTableDownstream(
    documentWithFormat: AuthoredGraphDocument,
  ) {
    const applyAuthoringCommands =
      vi.fn<(commands: readonly GraphCommand[]) => void>();
    const props = input({
      nodes: [extractNode],
      nodesRef: { current: [extractNode] },
      authoredDocumentRef: { current: documentWithFormat },
      contextualDiscovery: downstreamSession(),
      applyAuthoringCommands,
    });
    return { applyAuthoringCommands, props, placement: makeTablePlacement() };
  }

  it("adds Make table under an extraction and copies the format's edge in one batch", async () => {
    const { applyAuthoringCommands, props, placement } =
      confirmMakeTableDownstream({
        ...document,
        edges: [formatEdge],
      });
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.confirmContextualDiscovery(
      makeTableCandidate,
      makeTableChoice,
      placement,
    );

    expect(applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = applyAuthoringCommands.mock.calls[0]?.[0] ?? [];
    expect(commands.map((command) => command.kind)).toEqual([
      "add_node",
      "add_edge",
      "add_edge",
    ]);
    const [node, dataEdge, formatCopy] = commands;
    if (
      node?.kind !== "add_node" ||
      dataEdge?.kind !== "add_edge" ||
      formatCopy?.kind !== "add_edge"
    ) {
      throw new Error("expected a node and two edges");
    }
    // The data wire goes where the drop pointed; the format copy is its own
    // wire from the builder to the new card, with an id of its own.
    expect(dataEdge.edge.to_node).toBe(node.node.id);
    expect(dataEdge.edge.to_port).toBe("data");
    expect(formatCopy.edge).toMatchObject({
      from_node: "builder-1",
      from_port: "schema",
      to_node: node.node.id,
      to_port: "json_schema",
      to_plug: null,
    });
    expect(formatCopy.edge.id).not.toBe(formatEdge.id);
    expect(props.closeContextualDiscovery).toHaveBeenCalledTimes(1);
  });

  it.each([
    { under: "tables", expected: "tables" },
    { under: null, expected: "read" },
  ])(
    "adds a step to the Graph under it ($under), else to its source's",
    async ({ under, expected }) => {
      const { applyAuthoringCommands, props, placement } =
        confirmMakeTableDownstream({ ...document });
      const source = addNodeCommand(
        props.contextualDiscovery!.sourceNodeId,
        createWorkflowNodeData(nodeSpecFixture({ operator_id: "extract" })),
        { x: 0, y: 0 },
        "read",
      ).node;
      const { result } = await renderHook(useCanvasDiscovery, {
        ...props,
        authoredDocumentRef: { current: { ...document, nodes: [source] } },
        graphAtPoint: () => under,
      });

      result.current.confirmContextualDiscovery(
        makeTableCandidate,
        makeTableChoice,
        placement,
      );

      const [added] = applyAuthoringCommands.mock.calls[0]?.[0] ?? [];
      expect(added).toMatchObject({
        kind: "add_node",
        node: { graph_id: expected },
      });
    },
  );

  it("copies a dropped format origin into the same batch", async () => {
    const { applyAuthoringCommands, props, placement } =
      confirmMakeTableDownstream({
        ...document,
        origins: [{ ...formatOrigin, role: "constant" }],
      });
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.confirmContextualDiscovery(
      makeTableCandidate,
      makeTableChoice,
      placement,
    );

    expect(applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = applyAuthoringCommands.mock.calls[0]?.[0] ?? [];
    expect(commands.map((command) => command.kind)).toEqual([
      "add_node",
      "add_edge",
      "add_origin",
    ]);
    const originCopy = commands[2];
    const newNode = commands[0];
    if (originCopy?.kind !== "add_origin" || newNode?.kind !== "add_node") {
      throw new Error("expected an origin copy");
    }
    expect(originCopy.origin).toMatchObject({
      to_node: newNode.node.id,
      to_port: "json_schema",
      to_plug: null,
      value: formatOrigin.value,
    });
    expect(originCopy.origin.id).not.toBe(formatOrigin.id);
  });

  it("connects only the data wire when the extraction has no format yet", async () => {
    const { applyAuthoringCommands, props, placement } =
      confirmMakeTableDownstream(document);
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    result.current.confirmContextualDiscovery(
      makeTableCandidate,
      makeTableChoice,
      placement,
    );

    expect(applyAuthoringCommands).toHaveBeenCalledTimes(1);
    const commands = applyAuthoringCommands.mock.calls[0]?.[0] ?? [];
    expect(commands.map((command) => command.kind)).toEqual([
      "add_node",
      "add_edge",
    ]);
  });

  it("discovers text-input nodes for a markdown card via markdown_to_text conversion", async () => {
    const geonamesSpec = nodeSpecFixture({
      operator_id: "gis.geonames.lookup",
      title: "GeoNames lookup",
      inputs: [
        artifactPortFixture({
          name: "name",
          direction: "input",
          title: "Place name",
          artifact_type: { id: "scalar.text", schema_version: 1 },
        }),
      ],
      outputs: [],
    });
    const markdownRegistry: NodeRegistry = {
      ...registry,
      nodes: [geonamesSpec],
      artifact_types: [
        ...registry.artifact_types,
        {
          key: { id: "text.markdown", schema_version: 1 },
          title: "Transcribed text",
          preview_kind: "markdown",
          payload_schema: {},
          field_projections: [
            {
              path: ["markdown"],
              target_artifact_type: { id: "scalar.text", schema_version: 1 },
              title: "Markdown",
            },
          ],
          bundle: { format: "inline-json", version: 1 },
        },
      ],
      artifact_conversions: [
        {
          key: { id: "builtin.text.markdown_to_text", version: 1 },
          title: "As text",
          source_artifact_type: { id: "text.markdown", schema_version: 1 },
          target_artifact_type: { id: "scalar.text", schema_version: 1 },
        },
      ],
    };
    const markdownCard = {
      id: "card-md",
      type: "artifactCard",
      position: { x: 0, y: 0 },
      data: {
        title: "Notes",
        artifactRef: {
          artifact_id: "art-md",
          artifact_type: "text.markdown",
          schema_version: 1,
          content_hash: null,
        },
      },
    } as unknown as ArtifactCardCanvasState["nodes"][number];
    const openContextualDiscovery = vi.fn();
    const props = input({
      running: true,
      registry: markdownRegistry,
      activeCardLayer: { ...cards, nodes: [markdownCard] },
      openContextualDiscovery,
    });
    const { result } = await renderHook(
      (next: UseCanvasDiscoveryInput) => useCanvasDiscovery(next),
      props,
    );

    const opened = result.current.handleArtifactCardConnectionDrop({
      cardId: "card-md",
      slot: { col: 10, row: 2, widthCells: 8, heightCells: 4 },
    });

    expect(opened).toBe(true);
    expect(openContextualDiscovery).toHaveBeenCalledTimes(1);
    const session = openContextualDiscovery.mock.calls[0]?.[0] as
      ContextualDiscoverySession | undefined;
    expect(session?.candidates.map((c) => c.spec.operator_id)).toEqual([
      "gis.geonames.lookup",
    ]);
    expect(
      session?.candidates[0]?.choices.map((c) => ({
        port: c.candidatePort.name,
        kind: c.route.kind,
        conversionIds: c.route.conversionPath.map((step) => step.key.id),
      })),
    ).toEqual([
      {
        port: "name",
        kind: "conversion",
        conversionIds: ["builtin.text.markdown_to_text"],
      },
    ]);
  });
});
