import { describe, expect, it } from "vitest";

import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import { runEffectReducer } from "@/lib/state/effect-reducer";

import { freshOperatorCardSize } from "../cell-canvas/cell-operator-adapter";
import {
  CELL_SIZE,
  FIRST_PORT_ROW,
  PORT_ROW_PITCH,
} from "../cell-canvas/cell-model";
import {
  DEFAULT_NODE_PLACEMENT_HEIGHT,
  DEFAULT_NODE_WIDTH,
  OPERATOR_FIRST_PORT_ROW,
  OPERATOR_PORT_CELL_SIZE,
  OPERATOR_PORT_ROW_PITCH,
  SERVICE_PROVIDER_GAP,
  operatorPortCenterOffset,
} from "./node-layout";
import {
  boundWorkspaceKeyNotice,
  decidePendingBinding,
  partitionPendingBindings,
  pendingWorkspaceKeyNotice,
  bindingFailureMessage,
  type PendingSharedBinding,
} from "./pending-shared-binding";
import type { ContextualRouteChoice } from "./node-catalog";
import {
  initialServiceEnginePromptState,
  serviceEngineCandidateRows,
  serviceEnginePromptReducer,
  serviceProviderFootprint,
  visibleEngineCandidates,
  type ServiceEngineConsumer,
  type ServiceEngineDraftIds,
  type ServiceEnginePromptAction,
  type ServiceEnginePromptEffect,
  type ServiceEnginePromptState,
  type ServiceEngineVault,
  type ServiceEngineWorld,
} from "./service-engine-prompt";
import {
  artifactPortFixture,
  nodeSpecFixture,
  servicePortFixture,
} from "../test-fixtures";

const contract = { id: "ocr.document", version: 1 };
const IDLE = initialServiceEnginePromptState();
const DRAFTS: ServiceEngineDraftIds = {
  nodeId: "node-provider",
  edgeId: "edge-provider",
};
const POSITION = { x: 480, y: 160 };

function enginePort(
  name: string,
  direction: Port["direction"],
  title: string,
  features?: readonly string[],
): Port {
  return servicePortFixture({
    name,
    title,
    direction,
    required: true,
    service_contracts: [contract],
    service_features: features ? [{ contract, features: [...features] }] : [],
  });
}

function featureOutput(name: string, title: string, feature: string): Port {
  return artifactPortFixture({
    name,
    title,
    direction: "output",
    required: false,
    requires_service_feature: { input_port: "engine", feature },
  });
}

function secretInput(providerKind: string) {
  return {
    name: "api_key",
    title: "API key",
    config_dependencies: [],
    provider_kind: providerKind,
    supports_verification: false,
  };
}

function providerSpec(
  id: string,
  title: string,
  features: readonly string[],
  options: Partial<NodeSpec> = {},
): NodeSpec {
  return nodeSpecFixture({
    operator_id: id,
    title,
    description: `${title} reads a page.`,
    plugin_slug: "ocr",
    outputs: [enginePort("ocr", "output", title, features)],
    ...options,
  });
}

const documentOcr = nodeSpecFixture({
  operator_id: "ocr.read_document",
  title: "Document OCR",
  description: "Read a scan.",
  plugin_slug: "ocr",
  inputs: [enginePort("engine", "input", "OCR engine")],
  outputs: [
    featureOutput("blocks", "Text blocks", "blocks"),
    featureOutput("boxes", "Boxes on the page", "regions"),
  ],
});

const mistral = providerSpec("mistral.ocr", "Mistral OCR", [
  "blocks",
  "regions",
]);
const reducto = providerSpec("reducto.ocr", "Reducto", ["blocks"], {
  secret_inputs: [secretInput("reducto")],
});
const localEngine = providerSpec("local.ocr", "Local OCR", [
  "blocks",
  "regions",
]);
const hidden = providerSpec("hidden.ocr", "Hidden OCR", ["blocks", "regions"], {
  catalog_visible: false,
});

function registryOf(nodes: readonly NodeSpec[]): NodeRegistry {
  return {
    packs: [],
    plugins: [
      {
        slug: "ocr",
        title: "OCR",
        origin: "builtin",
        entry_kind: "plugin",
      },
    ],
    artifact_types: [],
    artifact_conversions: [],
    nodes: [...nodes],
  };
}

function vault(
  overrides: Partial<ServiceEngineVault> = {},
): ServiceEngineVault {
  return {
    canEditProject: true,
    credentials: [],
    deploymentDefaults: [],
    ...overrides,
  };
}

function world(
  nodes: readonly NodeSpec[],
  vaultOverrides: Partial<ServiceEngineVault> = {},
  occupiedRects?: ServiceEngineWorld["occupiedRects"],
  providerFootprints?: ServiceEngineWorld["providerFootprints"],
): ServiceEngineWorld {
  return {
    registry: registryOf(nodes),
    catalogNodes: nodes,
    vault: vault(vaultOverrides),
    ...(occupiedRects ? { occupiedRects } : {}),
    ...(providerFootprints ? { providerFootprints } : {}),
  };
}

function leftSlot(y = POSITION.y, height = 150) {
  return {
    x: POSITION.x - DEFAULT_NODE_WIDTH - SERVICE_PROVIDER_GAP,
    y,
    width: DEFAULT_NODE_WIDTH,
    height,
  };
}

function boxesOverlap(
  a: { x: number; y: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  const card = {
    x: a.x,
    y: a.y,
    width: DEFAULT_NODE_WIDTH,
    height: DEFAULT_NODE_PLACEMENT_HEIGHT,
  };
  return (
    card.x < b.x + b.width &&
    b.x < card.x + card.width &&
    card.y < b.y + b.height &&
    b.y < card.y + card.height
  );
}

function consumer(
  spec: NodeSpec = documentOcr,
  satisfiedInputs: readonly string[] = [],
  position = POSITION,
): ServiceEngineConsumer {
  return { id: "node-ocr", position, spec, satisfiedInputs };
}

function outputChoice(
  spec: NodeSpec,
  portName?: string,
): ContextualRouteChoice {
  const candidatePort = portName
    ? spec.outputs.find((port) => port.name === portName)
    : spec.outputs[0];
  if (!candidatePort) throw new Error(`missing output ${portName ?? ""}`);
  return {
    candidatePort,
    route: { kind: "exact", conversionPath: [] },
    collectionMode: "direct",
    usesInstancePlug: false,
  };
}

function pick(
  next: ServiceEngineConsumer = consumer(),
  scene: ServiceEngineWorld | null = world([mistral, reducto]),
  portName = "engine",
  gates: { canEdit?: boolean; running?: boolean; graphId?: string } = {},
): ServiceEnginePromptAction {
  return {
    type: "pick_engine",
    graphId: gates.graphId ?? "graph-1",
    canEdit: gates.canEdit ?? true,
    running: gates.running ?? false,
    consumer: next,
    portName,
    world: scene,
  };
}

function wireDrop(input: {
  spec: NodeSpec;
  scene: ServiceEngineWorld;
  placedPosition: { readonly x: number; readonly y: number };
  portName?: string;
  choice?: ContextualRouteChoice;
  gates?: { canEdit?: boolean; running?: boolean; graphId?: string };
}): ServiceEnginePromptAction {
  return {
    type: "connect_from_wire_drop",
    graphId: input.gates?.graphId ?? "graph-1",
    canEdit: input.gates?.canEdit ?? true,
    running: input.gates?.running ?? false,
    consumerNodeId: "node-ocr",
    servicePortName: input.portName ?? "engine",
    spec: input.spec,
    choice: input.choice ?? outputChoice(input.spec),
    world: input.scene,
    draftIds: DRAFTS,
    placedPosition: input.placedPosition,
  };
}

function step(
  state: ServiceEnginePromptState,
  action: ServiceEnginePromptAction,
) {
  return runEffectReducer(serviceEnginePromptReducer, state, action);
}

function connectOf(effects: readonly ServiceEnginePromptEffect[]) {
  const effect = effects.find(
    (candidate) => candidate.type === "connect_provider",
  );
  if (!effect || effect.type !== "connect_provider") {
    throw new Error("expected a connect effect");
  }
  return effect;
}

function openOf(effects: readonly ServiceEnginePromptEffect[]) {
  const effect = effects.find((candidate) => candidate.type === "open_prompt");
  if (!effect || effect.type !== "open_prompt") {
    throw new Error("expected an open effect");
  }
  return effect;
}

function addedNode(effects: readonly ServiceEnginePromptEffect[]) {
  const node = connectOf(effects).commands[0];
  if (node?.kind !== "add_node") throw new Error("expected add_node");
  return node;
}

describe("service engine prompt", () => {
  it("does not connect a provider until the person picks or drops a wire", () => {
    expect(step(IDLE, { type: "abort" })).toEqual({
      state: IDLE,
      effects: [],
    });
    expect(step(IDLE, { type: "prompt_closed" }).state).toBe(IDLE);
    const scene = world([localEngine]);
    const picked = step(IDLE, pick(consumer(), scene));
    expect(picked.state.phase).toBe("prompting");
    expect(
      picked.effects.some((effect) => effect.type === "connect_provider"),
    ).toBe(false);
    expect(openOf(picked.effects).candidates).toHaveLength(1);
  });

  it("stays idle when editing is closed, a run is active, or the graph id is empty", () => {
    const scene = world([mistral]);
    for (const gates of [
      { canEdit: false },
      { running: true },
      { graphId: "" },
    ]) {
      const picked = step(IDLE, pick(consumer(), scene, "engine", gates));
      expect(picked.state).toBe(IDLE);
      expect(picked.effects).toEqual([]);
      const dropped = step(
        IDLE,
        wireDrop({
          spec: localEngine,
          scene,
          placedPosition: { x: 10, y: 20 },
          gates,
        }),
      );
      expect(dropped.state).toBe(IDLE);
      expect(dropped.effects).toEqual([]);
    }
  });

  it("ignores Pick engine on a satisfied port or a node with no service input", () => {
    const scene = world([mistral]);
    const satisfied = step(
      IDLE,
      pick(consumer(documentOcr, ["engine"]), scene),
    );
    expect(satisfied.state).toBe(IDLE);
    expect(satisfied.effects).toEqual([]);
    const plain = step(
      IDLE,
      pick(
        consumer(nodeSpecFixture({ operator_id: "note.pad", title: "Note" })),
        scene,
      ),
    );
    expect(plain.state).toBe(IDLE);
  });

  it("opens the picker for one ready provider and does not connect it", () => {
    const scene = world([localEngine]);
    const picked = step(IDLE, pick(consumer(), scene));
    expect(picked.state.phase).toBe("prompting");
    expect(openOf(picked.effects).servicePortName).toBe("engine");
    expect(
      openOf(picked.effects).candidates.map((entry) => entry.spec.title),
    ).toEqual(["Local OCR"]);
    expect(
      picked.effects.some((effect) => effect.type === "connect_provider"),
    ).toBe(false);
  });

  it("stays idle when Pick engine has no visible provider or no catalog", () => {
    const hiddenOnly = step(IDLE, pick(consumer(), world([hidden])));
    expect(hiddenOnly.state).toBe(IDLE);
    expect(hiddenOnly.effects).toEqual([]);
    const noWorld = step(IDLE, pick(consumer(), null));
    expect(noWorld.state).toBe(IDLE);
    expect(noWorld.effects).toEqual([]);
  });

  it("closes an open prompt when the graph, edit right, or run changes", () => {
    const prompting = step(IDLE, pick()).state;
    expect(
      step(prompting, {
        type: "gates",
        graphId: "graph-1",
        canEdit: true,
        running: false,
      }).state,
    ).toBe(prompting);
    expect(
      step(prompting, {
        type: "gates",
        graphId: "other",
        canEdit: true,
        running: false,
      }),
    ).toMatchObject({
      state: { phase: "idle" },
      effects: [{ type: "close_prompt" }],
    });
    expect(
      step(prompting, {
        type: "gates",
        graphId: "graph-1",
        canEdit: false,
        running: false,
      }).effects,
    ).toEqual([{ type: "close_prompt" }]);
    expect(
      step(prompting, {
        type: "gates",
        graphId: "graph-1",
        canEdit: true,
        running: true,
      }).state.phase,
    ).toBe("idle");
  });

  it("opens beside the clicked port and records readiness for an ambiguous key", () => {
    const cases: Array<{
      vault: Partial<ServiceEngineVault>;
      readiness: string;
    }> = [
      { vault: {}, readiness: "Needs API key" },
      {
        vault: {
          credentials: [
            { id: "a", label: "A", providerKind: "reducto" },
            { id: "b", label: "B", providerKind: "reducto" },
          ],
        },
        readiness: "Workspace key ready",
      },
      {
        vault: {
          canEditProject: false,
          credentials: [{ id: "a", label: "A", providerKind: "reducto" }],
        },
        readiness: "Workspace key ready",
      },
    ];
    for (const entry of cases) {
      const result = step(
        IDLE,
        pick(consumer(), world([reducto], entry.vault)),
      );
      const effect = openOf(result.effects);
      expect(result.state.phase).toBe("prompting");
      expect(effect.portTitle).toBe("OCR engine");
      expect(effect.flowPosition).toEqual({
        x: POSITION.x,
        y: POSITION.y + 37.5,
      });
      expect(effect.rows["reducto.ocr@1"]).toMatchObject({
        readiness: entry.readiness,
        pills: ["Text blocks"],
      });
    }
  });

  it("opens the picker for two visible providers and ignores a hidden third", () => {
    const result = step(
      IDLE,
      pick(consumer(), world([mistral, reducto, hidden])),
    );
    const effect = openOf(result.effects);
    expect(effect.candidates.map((candidate) => candidate.spec.title)).toEqual([
      "Mistral OCR",
      "Reducto",
    ]);
    expect(effect.rows["mistral.ocr@1"]).toEqual({
      pills: ["Text blocks", "Boxes on the page"],
      readiness: "Ready (local)",
    });
    expect(effect.rows["reducto.ocr@1"]?.readiness).toBe("Needs API key");
  });

  it("formats a feature the consumer does not title", () => {
    const extra = providerSpec("extra.ocr", "Extra OCR", ["line_items"]);
    const result = step(IDLE, pick(consumer(), world([mistral, extra])));
    expect(openOf(result.effects).rows["extra.ocr@1"]?.pills).toEqual([
      "Line items",
    ]);
  });

  it("builds the same readiness and pills the wire-drop menu shows", () => {
    const scene = world([mistral, reducto, hidden]);
    const port = documentOcr.inputs[0];
    if (!port) throw new Error("missing engine port");
    const candidates = visibleEngineCandidates({
      port,
      registry: scene.registry,
      catalogNodes: scene.catalogNodes,
    });
    expect(
      serviceEngineCandidateRows({
        candidates,
        port,
        consumer: documentOcr,
        vault: scene.vault,
      }),
    ).toEqual({
      "mistral.ocr@1": {
        pills: ["Text blocks", "Boxes on the page"],
        readiness: "Ready (local)",
      },
      "reducto.ocr@1": {
        pills: ["Text blocks"],
        readiness: "Needs API key",
      },
    });
  });

  it("places a wire-dropped provider at the drop and keeps a ready consumer selected", () => {
    const drop = { x: 640, y: 280 };
    const scene = world([localEngine], {}, [leftSlot()]);
    const result = step(
      IDLE,
      wireDrop({ spec: localEngine, scene, placedPosition: drop }),
    );
    const effect = connectOf(result.effects);
    expect(result.state).toEqual({ phase: "idle" });
    expect(effect.selectNodeId).toBe("node-ocr");
    expect(effect.toast).toBe("Connected Local OCR");
    expect(effect.undoNodeId).toBe("node-provider");
    expect(effect.bindings).toEqual([]);
    expect(effect.commands.map((command) => command.kind)).toEqual([
      "add_node",
      "add_edge",
    ]);
    expect(addedNode(result.effects).node.position).toEqual(drop);
    expect(addedNode(result.effects).node.id).toBe("node-provider");
    const edge = effect.commands[1];
    if (edge?.kind !== "add_edge") throw new Error("expected add_edge");
    expect(edge.edge).toMatchObject({
      id: "edge-provider",
      from_node: "node-provider",
      to_node: "node-ocr",
      to_port: "engine",
    });
  });

  it("binds the one shared key when a wire drop chooses that provider", () => {
    const drop = { x: 120, y: 40 };
    const scene = world([reducto], {
      credentials: [
        { id: "cred-1", label: "Team Reducto", providerKind: "reducto" },
      ],
    });
    const effect = connectOf(
      step(IDLE, wireDrop({ spec: reducto, scene, placedPosition: drop }))
        .effects,
    );
    expect(addedNode([effect]).node.position).toEqual(drop);
    expect(effect.selectNodeId).toBe("node-ocr");
    expect(effect.toast).toBe(pendingWorkspaceKeyNotice("Reducto"));
    expect(effect.providerTitle).toBe("Reducto");
    expect(effect.graphId).toBe("graph-1");
    expect(effect.bindings).toEqual([
      {
        secretName: "api_key",
        credentialId: "cred-1",
        label: "Team Reducto",
      },
    ]);
  });

  it("selects the wire-dropped provider when a key or required configuration is still missing", () => {
    const drop = { x: 80, y: 90 };
    const missingKey = connectOf(
      step(
        IDLE,
        wireDrop({
          spec: reducto,
          scene: world([reducto]),
          placedPosition: drop,
        }),
      ).effects,
    );
    expect(missingKey.selectNodeId).toBe("node-provider");
    expect(missingKey.toast).toBe("Connected Reducto");
    expect(missingKey.bindings).toEqual([]);

    const unconfigured = {
      ...localEngine,
      config_schema: {
        type: "object",
        required: ["model"],
        properties: { model: { type: "string" } },
      },
    };
    const needsConfig = connectOf(
      step(
        IDLE,
        wireDrop({
          spec: unconfigured,
          scene: world([unconfigured]),
          placedPosition: drop,
        }),
      ).effects,
    );
    expect(needsConfig.selectNodeId).toBe("node-provider");
    expect(needsConfig.toast).toBe("Connected Local OCR");
    expect(addedNode([needsConfig]).node.position).toEqual(drop);
  });

  it("closes an open picker when a wire drop confirms a provider", () => {
    const prompting = step(
      IDLE,
      pick(consumer(), world([mistral, localEngine])),
    );
    expect(prompting.state.phase).toBe("prompting");
    const drop = { x: 300, y: 140 };
    const chosen = step(
      prompting.state,
      wireDrop({
        spec: localEngine,
        scene: world([localEngine]),
        placedPosition: drop,
      }),
    );
    expect(chosen.effects[0]).toEqual({ type: "close_prompt" });
    expect(chosen.state).toEqual({ phase: "idle" });
    expect(addedNode(chosen.effects).node.position).toEqual(drop);
    expect(connectOf(chosen.effects).selectNodeId).toBe("node-ocr");
  });

  it("places the picked provider, binds its one shared key, and selects it while another key is missing", () => {
    const both = providerSpec("split.ocr", "Split OCR", ["blocks"], {
      secret_inputs: [
        secretInput("reducto"),
        {
          name: "backup_key",
          title: "Backup key",
          config_dependencies: [],
          provider_kind: "backup",
          supports_verification: false,
        },
      ],
    });
    const scene = world([mistral, both], {
      credentials: [
        { id: "cred-1", label: "Team Reducto", providerKind: "reducto" },
      ],
    });
    const opened = step(IDLE, pick(consumer(), scene));
    expect(opened.state.phase).toBe("prompting");
    const candidate = openOf(opened.effects).candidates.find(
      (entry) => entry.spec.operator_id === "split.ocr",
    );
    const choice = candidate?.choices[0];
    if (!candidate || !choice || opened.state.phase !== "prompting") {
      throw new Error("missing split provider");
    }
    const chosen = step(opened.state, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: candidate.spec,
      choice,
      world: scene,
      draftIds: DRAFTS,
    });
    const effect = connectOf(chosen.effects);
    expect(chosen.effects[0]?.type).toBe("close_prompt");
    expect(chosen.state).toEqual({ phase: "idle" });
    expect(effect.bindings).toEqual([
      {
        secretName: "api_key",
        credentialId: "cred-1",
        label: "Team Reducto",
      },
    ]);
    expect(effect.selectNodeId).toBe("node-provider");
    expect(effect.toast).toBe(pendingWorkspaceKeyNotice("Split OCR"));
  });

  it("selects a picked provider that still needs required configuration", () => {
    const configured = providerSpec("local.ocr", "Local OCR", ["blocks"], {
      config_schema: {
        type: "object",
        required: ["region"],
        properties: { region: { type: "string" } },
      },
    });
    const scene = world([mistral, configured]);
    const prompting = step(IDLE, pick(consumer(), scene));
    const candidate = openOf(prompting.effects).candidates.find(
      (entry) => entry.spec.operator_id === "local.ocr",
    );
    const choice = candidate?.choices[0];
    if (!candidate || !choice || prompting.state.phase !== "prompting") {
      throw new Error("picker did not open");
    }
    const chosen = step(prompting.state, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: candidate.spec,
      choice,
      world: scene,
      draftIds: DRAFTS,
    });
    expect(connectOf(chosen.effects).selectNodeId).toBe("node-provider");
    expect(connectOf(chosen.effects).toast).toBe("Connected Local OCR");
  });

  it("keeps the consumer selected when the picked provider is ready to run", () => {
    const scene = world([mistral, reducto]);
    const prompting = step(IDLE, pick(consumer(), scene));
    const candidate = openOf(prompting.effects).candidates.find(
      (entry) => entry.spec.operator_id === "mistral.ocr",
    );
    const choice = candidate?.choices[0];
    if (!candidate || !choice || prompting.state.phase !== "prompting") {
      throw new Error("picker did not open");
    }
    const chosen = step(prompting.state, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: candidate.spec,
      choice,
      world: scene,
      draftIds: DRAFTS,
    });
    expect(connectOf(chosen.effects).selectNodeId).toBe("node-ocr");
    expect(connectOf(chosen.effects).bindings).toEqual([]);
  });

  it("connects a deployment default from Pick without writing a shared binding", () => {
    const scene = world([reducto], {
      canEditProject: false,
      deploymentDefaults: [
        { operatorId: "reducto.ocr", secretName: "api_key" },
      ],
    });
    const prompting = step(IDLE, pick(consumer(), scene));
    const candidate = openOf(prompting.effects).candidates[0];
    const choice = candidate?.choices[0];
    if (!candidate || !choice || prompting.state.phase !== "prompting") {
      throw new Error("picker did not open");
    }
    const effect = connectOf(
      step(prompting.state, {
        type: "provider_chosen",
        graphId: "graph-1",
        canEdit: true,
        running: false,
        spec: candidate.spec,
        choice,
        world: scene,
        draftIds: DRAFTS,
      }).effects,
    );
    expect(effect.bindings).toEqual([]);
    expect(effect.toast).toBe("Connected Reducto");
    expect(effect.selectNodeId).toBe("node-ocr");
  });

  it("opens beside the clicked port and ignores a click on a satisfied one", () => {
    const scene = world([mistral, reducto]);
    const picked = step(IDLE, pick(consumer(), scene));
    expect(picked.state.phase).toBe("prompting");
    expect(openOf(picked.effects).servicePortName).toBe("engine");
    const ignored = step(IDLE, pick(consumer(documentOcr, ["engine"]), scene));
    expect(ignored.state).toBe(IDLE);
  });

  it("ignores a choice that arrives after the prompt has closed", () => {
    const scene = world([mistral]);
    const result = step(IDLE, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: mistral,
      choice: outputChoice(mistral),
      world: scene,
      draftIds: DRAFTS,
    });
    expect(result.state).toBe(IDLE);
    expect(result.effects).toEqual([]);
  });

  it("closes an open prompt when the gesture is aborted", () => {
    const prompting = step(IDLE, pick()).state;
    const closed = step(prompting, { type: "prompt_closed" });
    expect(closed.state).toEqual({ phase: "idle" });
    expect(closed.effects).toEqual([{ type: "close_prompt" }]);
    expect(step(IDLE, { type: "prompt_closed" }).state).toBe(IDLE);
    expect(step(prompting, { type: "abort" }).effects).toEqual([
      { type: "close_prompt" },
    ]);
  });

  it("lines the provider up with a service port that is not the first input", () => {
    const scan = artifactPortFixture({
      name: "scan",
      title: "Scan",
      direction: "input",
      required: false,
    });
    const spec: NodeSpec = {
      ...documentOcr,
      inputs: [scan, documentOcr.inputs[0]!],
    };
    const shift = OPERATOR_PORT_ROW_PITCH * OPERATOR_PORT_CELL_SIZE;
    const scene = world([localEngine]);
    const opened = step(IDLE, pick(consumer(spec), scene));
    expect(openOf(opened.effects).flowPosition).toEqual({
      x: POSITION.x,
      y: POSITION.y + 87.5,
    });
    const candidate = openOf(opened.effects).candidates[0];
    const choice = candidate?.choices[0];
    if (!candidate || !choice || opened.state.phase !== "prompting") {
      throw new Error("picker did not open");
    }
    const chosen = step(opened.state, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: candidate.spec,
      choice,
      world: scene,
      draftIds: DRAFTS,
    });
    expect(addedNode(chosen.effects).node.position).toEqual({
      x: POSITION.x - DEFAULT_NODE_WIDTH - SERVICE_PROVIDER_GAP,
      y: POSITION.y + shift,
    });
  });

  it("lines a picked provider up when its service output is not the first port", () => {
    const log = artifactPortFixture({
      name: "log",
      title: "Log",
      direction: "output",
      required: false,
    });
    const shifted = providerSpec("shifted.ocr", "Shifted OCR", ["blocks"], {
      outputs: [log, enginePort("ocr", "output", "Shifted OCR", ["blocks"])],
    });
    const scene = world([mistral, shifted]);
    const prompting = step(IDLE, pick(consumer(), scene));
    const candidate = openOf(prompting.effects).candidates.find(
      (entry) => entry.spec.operator_id === "shifted.ocr",
    );
    const choice = candidate?.choices.find(
      (entry) => entry.candidatePort.name === "ocr",
    );
    if (!candidate || !choice || prompting.state.phase !== "prompting") {
      throw new Error("picker did not open");
    }
    const chosen = step(prompting.state, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: candidate.spec,
      choice,
      world: scene,
      draftIds: DRAFTS,
    });
    expect(addedNode(chosen.effects).node.position).toEqual({
      x: POSITION.x - DEFAULT_NODE_WIDTH - SERVICE_PROVIDER_GAP,
      y: POSITION.y - OPERATOR_PORT_ROW_PITCH * OPERATOR_PORT_CELL_SIZE,
    });
  });

  it("clears an obstacle when the chosen provider's service is its second output", () => {
    const log = artifactPortFixture({
      name: "log",
      title: "Log",
      direction: "output",
      required: false,
    });
    const shifted = providerSpec("shifted.ocr", "Shifted OCR", ["blocks"], {
      outputs: [log, enginePort("ocr", "output", "Shifted OCR", ["blocks"])],
    });
    const align = OPERATOR_PORT_ROW_PITCH * OPERATOR_PORT_CELL_SIZE;
    const obstacle = leftSlot(POSITION.y - align, align + 120);
    const scene = world([mistral, shifted], {}, [obstacle]);
    const prompting = step(IDLE, pick(consumer(), scene));
    const opened = openOf(prompting.effects);
    const clearY = obstacle.y + obstacle.height + SERVICE_PROVIDER_GAP;
    const candidate = opened.candidates.find(
      (entry) => entry.spec.operator_id === "shifted.ocr",
    );
    const choice = candidate?.choices.find(
      (entry) => entry.candidatePort.name === "ocr",
    );
    if (!candidate || !choice || prompting.state.phase !== "prompting") {
      throw new Error("picker did not open");
    }
    const chosen = step(prompting.state, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: candidate.spec,
      choice,
      world: scene,
      draftIds: DRAFTS,
    });
    const node = addedNode(chosen.effects);
    expect(node.node.position).toEqual({ x: obstacle.x, y: clearY });
    expect(boxesOverlap(node.node.position, obstacle)).toBe(false);
    expect(clearY).toBeGreaterThan(POSITION.y);
    expect(clearY).toBeGreaterThan(POSITION.y - align);
  });

  it("keeps a second-output provider on its own row when the blocker covers only the first", () => {
    const log = artifactPortFixture({
      name: "log",
      title: "Log",
      direction: "output",
      required: false,
    });
    const shifted = providerSpec("shifted.ocr", "Shifted OCR", ["blocks"], {
      outputs: [log, enginePort("ocr", "output", "Shifted OCR", ["blocks"])],
    });
    const align = OPERATOR_PORT_ROW_PITCH * OPERATOR_PORT_CELL_SIZE;
    const size = serviceProviderFootprint(shifted);
    const output0Bottom = POSITION.y + size.height;
    const output1Bottom = POSITION.y - align + size.height;
    expect(output0Bottom).toBeGreaterThan(output1Bottom);
    const obstacle = leftSlot(output1Bottom, output0Bottom - output1Bottom);
    const scene = world([mistral, shifted], {}, [obstacle], {
      [`${shifted.operator_id}@${shifted.operator_version}`]: size,
    });
    const prompting = step(IDLE, pick(consumer(), scene));
    if (prompting.state.phase !== "prompting") {
      throw new Error("picker did not open");
    }
    const candidate = openOf(prompting.effects).candidates.find(
      (entry) => entry.spec.operator_id === "shifted.ocr",
    );
    const choice = candidate?.choices.find(
      (entry) => entry.candidatePort.name === "ocr",
    );
    if (!candidate || !choice) throw new Error("picker did not open");
    const chosen = step(prompting.state, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: candidate.spec,
      choice,
      world: scene,
      draftIds: DRAFTS,
    });
    expect(addedNode(chosen.effects).node.position).toEqual({
      x: POSITION.x - size.width - SERVICE_PROVIDER_GAP,
      y: POSITION.y - align,
    });
    expect(freshOperatorCardSize(shifted, scene.registry)).toEqual(size);
  });

  it("places a chosen provider below an artifact card in the left slot", () => {
    const obstacle = leftSlot();
    const scene = world([localEngine], {}, [obstacle]);
    const prompting = step(IDLE, pick(consumer(), scene));
    const candidate = openOf(prompting.effects).candidates[0];
    const choice = candidate?.choices[0];
    if (!candidate || !choice || prompting.state.phase !== "prompting") {
      throw new Error("picker did not open");
    }
    const chosen = step(prompting.state, {
      type: "provider_chosen",
      graphId: "graph-1",
      canEdit: true,
      running: false,
      spec: candidate.spec,
      choice,
      world: scene,
      draftIds: DRAFTS,
    });
    const node = addedNode(chosen.effects);
    expect(node.node.position).toEqual({
      x: obstacle.x,
      y: obstacle.y + obstacle.height + SERVICE_PROVIDER_GAP,
    });
    expect(boxesOverlap(node.node.position, obstacle)).toBe(false);
    expect(connectOf(chosen.effects).selectNodeId).toBe("node-ocr");
  });

  it("keeps the copied port pitch equal to the cell canvas", () => {
    expect(OPERATOR_PORT_CELL_SIZE).toBe(CELL_SIZE);
    expect(OPERATOR_FIRST_PORT_ROW).toBe(FIRST_PORT_ROW);
    expect(OPERATOR_PORT_ROW_PITCH).toBe(PORT_ROW_PITCH);
    expect(operatorPortCenterOffset(0)).toBe(37.5);
    expect(operatorPortCenterOffset(1)).toBe(87.5);
  });
});

describe("pending shared binding", () => {
  const binding: PendingSharedBinding = {
    nodeId: "node-provider",
    secretName: "api_key",
    credentialId: "cred-1",
    providerTitle: "Reducto",
    credentialLabel: "Team Reducto",
    graphId: "graph-1",
  };
  const canvas = new Set(["node-ocr", "node-provider"]);
  const savedWithout = new Set(["node-ocr"]);
  const savedWith = new Set(["node-ocr", "node-provider"]);

  it("waits until the provider appears on the saved head", () => {
    expect(
      decidePendingBinding({
        binding,
        graphId: "graph-1",
        canvasNodeIds: canvas,
        savedNodeIds: savedWithout,
      }),
    ).toBe("wait");
    expect(
      decidePendingBinding({
        binding,
        graphId: "graph-1",
        canvasNodeIds: canvas,
        savedNodeIds: savedWith,
      }),
    ).toBe("write");
  });

  it("drops a queued binding on undo and on a graph switch", () => {
    const queued = [binding];
    const undone = partitionPendingBindings({
      pending: queued,
      graphId: "graph-1",
      canvasNodeIds: new Set(["node-ocr"]),
      savedNodeIds: savedWith,
    });
    expect(undone.waiting).toEqual([]);
    expect(undone.ready).toEqual([]);

    const switched = partitionPendingBindings({
      pending: queued,
      graphId: "graph-2",
      canvasNodeIds: canvas,
      savedNodeIds: savedWith,
    });
    expect(switched.waiting).toEqual([]);
    expect(switched.ready).toEqual([]);
    expect(
      decidePendingBinding({
        binding,
        graphId: null,
        canvasNodeIds: canvas,
        savedNodeIds: savedWith,
      }),
    ).toBe("drop");
  });

  it("reports a binding error instead of swallowing it", () => {
    expect(bindingFailureMessage(new Error("network down"))).toBe(
      "network down",
    );
    expect(bindingFailureMessage(new Error("   "))).toBe(
      "Could not bind the workspace key.",
    );
    expect(bindingFailureMessage(null)).toBe(
      "Could not bind the workspace key.",
    );
    expect(pendingWorkspaceKeyNotice("Reducto")).toBe(
      "Connected Reducto · binding workspace key…",
    );
    expect(boundWorkspaceKeyNotice("Reducto", ["Team Reducto"])).toBe(
      "Connected Reducto using workspace key 'Team Reducto'",
    );
    expect(boundWorkspaceKeyNotice("Reducto", ["A", "B"])).toBe(
      "Connected Reducto using workspace keys 'A', 'B'",
    );
  });
});
