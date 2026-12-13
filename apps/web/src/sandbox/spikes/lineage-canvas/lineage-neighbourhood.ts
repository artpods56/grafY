/**
 * The lineage of one Stage pane as plain data, drawn in the canvas look: the
 * step whose output the pane shows, the steps one hop up and one hop down,
 * and everything further away collapsed into thin pipes that end in a name.
 * Built on the Stage's own flow graph (`buildStageFlowGraph`, plumbing
 * contracted) and its column layout (`layoutStageFlowGraph`); only the card
 * geometry is new. Imports no React and no DOM.
 */

import { portIsService } from "@/features/workbench/authoring/types";
import type { Point } from "@/features/workbench/cell-canvas/pipe-path";
import {
  buildStageFlowGraph,
  layoutStageFlowGraph,
  stageFlowOpenPanes,
  type StageFlowEdge,
  type StageFlowGraphData,
  type StageFlowNode,
} from "@/features/workbench/shell/stage/stage-flow-model";
import type { PaneSource } from "@/features/workbench/shell/stage/stage-types";

/** Canvas units, as the Nodes tab's cluster uses them. */
export const LINEAGE_GEOMETRY = {
  cardWidth: 216,
  sourceWidth: 176,
  header: 34,
  row: 25,
  bottom: 9,
  colGap: 72,
  rowGap: 26,
  pad: 18,
  portInset: 18,
  /** A tail's pipe, from the card edge to its name. */
  tailPipe: 30,
  /** One line of names tucked under a card. */
  sideLine: 19,
  laneStep: 9,
  firstLane: 18,
  /** A rough width per character of a 12.5px label, to reserve room. */
  charWidth: 6.6,
} as const;

const G = LINEAGE_GEOMETRY;

export interface LineagePaneRef {
  readonly id: string;
  readonly title: string;
  readonly source: PaneSource;
}

export interface LineageInput {
  readonly graph: StageFlowGraphData;
  readonly panes: readonly LineagePaneRef[];
  readonly activePaneId: string | null;
  /** The step to centre on; when absent, the active pane's step. */
  readonly focusStepId?: string | null;
}

export type LineageRole = "focus" | "upstream" | "downstream";

export interface LineagePort {
  readonly name: string;
  readonly label: string;
  readonly direction: "input" | "output";
  readonly artifactTypeId: string | null;
  /** List[T]: a double ring and a twin pipe. */
  readonly sequence: boolean;
  /** A step's review: a view of the step, with no hole. */
  readonly isReview: boolean;
  /** What a pane opens for this output; null for an input. */
  readonly source: PaneSource | null;
  /** Panes showing this output, in pane order. */
  readonly paneIds: readonly string[];
  /** A pipe or a tail in this view runs into the hole. */
  readonly connected: boolean;
  readonly centre: Point;
}

export interface LineageCard {
  /** The flow graph's id: `step:<node id>` or `card:<card id>`. */
  readonly id: string;
  readonly kind: "step" | "source";
  readonly stepId: string | null;
  readonly title: string;
  readonly role: LineageRole;
  readonly inputs: readonly LineagePort[];
  readonly outputs: readonly LineagePort[];
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** What a tail names: a step or a source, and the panes showing it. */
export interface LineageLink {
  readonly label: string;
  /** The step a click centres on; null for a source file. */
  readonly stepId: string | null;
  readonly paneIds: readonly string[];
}

export interface LineagePipe {
  readonly id: string;
  readonly points: readonly Point[];
  readonly artifactTypeId: string | null;
  readonly sequence: boolean;
  /** Helper steps collapsed into this pipe, by title; empty when direct. */
  readonly via: readonly string[];
}

/**
 * Where the lineage leaves the view: `in` and `out` run outward from the
 * outermost cards; `side-in` and `side-out` are a neighbour's other inputs
 * and outputs, named under its card.
 */
export type LineageTailKind = "in" | "out" | "side-in" | "side-out";

export interface LineageTail {
  readonly id: string;
  readonly kind: LineageTailKind;
  readonly link: LineageLink;
  readonly via: readonly string[];
  /** From the name to the hole for an input, from the hole to the name for an output. */
  readonly points: readonly Point[];
  /** The name's anchor: its end for `in`, its start otherwise. */
  readonly label: Point;
  readonly align: "start" | "end";
  readonly artifactTypeId: string | null;
  readonly sequence: boolean;
}

export interface LineageCrumb {
  readonly label: string;
  readonly stepId: string | null;
}

export interface LineageNeighbourhood {
  readonly focusId: string | null;
  readonly focusTitle: string | null;
  readonly cards: readonly LineageCard[];
  readonly pipes: readonly LineagePipe[];
  readonly tails: readonly LineageTail[];
  /** The way up to the focus, oldest first: `Spis wołości › Match place names › Review decisions`. */
  readonly crumbs: readonly LineageCrumb[];
  readonly width: number;
  readonly height: number;
}

// --- Reading the Graph ---------------------------------------------------------

interface PortEdge {
  readonly from: string;
  readonly fromPort: string;
  readonly to: string;
  readonly toPort: string;
}

/** Every data connection, card origins included, between flow-graph ids. */
function portEdgesOf(graph: StageFlowGraphData): PortEdge[] {
  const edges: PortEdge[] = [];
  for (const origin of graph.origins) {
    for (const cardId of origin.source_card_ids ?? []) {
      if (!cardId) continue;
      edges.push({
        from: `card:${cardId}`,
        fromPort: "out",
        to: `step:${origin.to_node}`,
        toPort: origin.to_port ?? "",
      });
    }
  }
  for (const edge of graph.edges) {
    if (edge.data?.enabled === false) continue;
    const source = graph.nodes.find((node) => node.id === edge.source);
    const port = source?.data.spec.outputs.find(
      (item) => item.name === edge.sourcePort,
    );
    if (!port || portIsService(port)) continue;
    edges.push({
      from: `step:${edge.source}`,
      fromPort: edge.sourcePort,
      to: `step:${edge.target}`,
      toPort: edge.targetPort,
    });
  }
  return edges;
}

/**
 * The port pairs a flow edge stands for: each wire leaving `from` that
 * reaches `to` directly or only through steps the flow graph hides.
 */
function portPairs(
  fromId: string,
  toId: string,
  portEdges: readonly PortEdge[],
  shown: ReadonlySet<string>,
): { fromPort: string; toPort: string }[] {
  const pairs = new Map<string, { fromPort: string; toPort: string }>();
  const walk = (at: string, fromPort: string, seen: ReadonlySet<string>) => {
    for (const edge of portEdges) {
      if (edge.from !== at) continue;
      if (edge.to === toId) {
        pairs.set(`${fromPort}>${edge.toPort}`, {
          fromPort,
          toPort: edge.toPort,
        });
        continue;
      }
      if (shown.has(edge.to) || seen.has(edge.to)) continue;
      walk(edge.to, fromPort, new Set([...seen, edge.to]));
    }
  };
  for (const edge of portEdges) {
    if (edge.from !== fromId) continue;
    if (edge.to === toId) {
      pairs.set(`${edge.fromPort}>${edge.toPort}`, {
        fromPort: edge.fromPort,
        toPort: edge.toPort,
      });
    } else if (!shown.has(edge.to)) {
      walk(edge.to, edge.fromPort, new Set([edge.to]));
    }
  }
  return [...pairs.values()];
}

/** The flow node a pane shows: its step, or the step feeding its card. */
function paneFlowNodeId(
  source: PaneSource,
  graph: StageFlowGraphData,
): string | null {
  switch (source.kind) {
    case "output":
    case "node":
    case "decision-queue":
      return `step:${source.nodeId}`;
    case "card": {
      const feed = graph.viewerEdges.find(
        (edge) => edge.target === source.cardId,
      );
      return feed ? `step:${feed.source}` : `card:${source.cardId}`;
    }
    default:
      return null;
  }
}

type ShownTarget =
  | { readonly kind: "output"; readonly nodeId: string; readonly port: string }
  | { readonly kind: "review"; readonly nodeId: string }
  | { readonly kind: "card"; readonly cardId: string };

function panesShowing(
  target: ShownTarget,
  panes: readonly LineagePaneRef[],
  graph: StageFlowGraphData,
): string[] {
  return panes
    .filter(({ source }) => {
      if (target.kind === "review") {
        return (
          source.kind === "decision-queue" && source.nodeId === target.nodeId
        );
      }
      if (target.kind === "card") {
        return source.kind === "card" && source.cardId === target.cardId;
      }
      if (source.kind === "output") {
        return source.nodeId === target.nodeId && source.port === target.port;
      }
      if (source.kind !== "card") return false;
      return graph.viewerEdges.some(
        (edge) =>
          edge.target === source.cardId &&
          edge.source === target.nodeId &&
          edge.data?.sourcePortName === target.port,
      );
    })
    .map((pane) => pane.id);
}

/** The panes showing what leaves `node` through `port`. */
function panesForOutput(
  node: StageFlowNode,
  port: string,
  panes: readonly LineagePaneRef[],
  graph: StageFlowGraphData,
): string[] {
  if (node.kind === "card" && node.cardId) {
    return panesShowing({ kind: "card", cardId: node.cardId }, panes, graph);
  }
  if (!node.nodeId) return [];
  return panesShowing(
    { kind: "output", nodeId: node.nodeId, port },
    panes,
    graph,
  );
}

/**
 * The name a person gave what leaves `node` through `port`: the source
 * file's card, or the card the output feeds, or else the step's title.
 */
function dataName(
  node: StageFlowNode,
  port: string,
  graph: StageFlowGraphData,
): string {
  if (node.kind === "card") return node.title;
  return cardNameFor(node, port, graph) ?? node.title;
}

/** The title of the canvas card an output feeds, when a person named one. */
function cardNameFor(
  node: StageFlowNode,
  port: string,
  graph: StageFlowGraphData,
): string | null {
  const feed = graph.viewerEdges.find(
    (edge) => edge.source === node.nodeId && edge.data?.sourcePortName === port,
  );
  const card = feed
    ? graph.viewers.find((viewer) => viewer.id === feed.target)
    : undefined;
  return card?.data.title?.trim() || null;
}

// --- Building the view --------------------------------------------------------

function labelRoom(label: string, paneMark: boolean): number {
  return label.length * G.charWidth + (paneMark ? 12 : 0);
}

interface DraftPort {
  readonly name: string;
  readonly label: string;
  readonly artifactTypeId: string | null;
  readonly sequence: boolean;
  readonly isReview: boolean;
  readonly source: PaneSource | null;
  readonly paneIds: readonly string[];
}

interface DraftCard {
  readonly node: StageFlowNode;
  readonly role: LineageRole;
  readonly inputs: readonly DraftPort[];
  readonly outputs: readonly DraftPort[];
  readonly width: number;
  readonly height: number;
}

interface DraftTail {
  readonly kind: LineageTailKind;
  readonly cardId: string;
  readonly port: string;
  readonly link: LineageLink;
  readonly via: readonly string[];
  readonly artifactTypeId: string | null;
  readonly sequence: boolean;
}

function outputShape(
  node: StageFlowNode,
  port: string,
  graph: StageFlowGraphData,
): boolean {
  if (node.kind === "card") {
    const viewer = graph.viewers.find((item) => item.id === node.cardId);
    const ref = viewer?.data.artifactRef;
    return ref !== null && ref !== undefined && "item_refs" in ref;
  }
  const spec = graph.nodes.find((item) => item.id === node.nodeId)?.data.spec;
  return spec?.outputs.find((item) => item.name === port)?.shape === "many";
}

function outputType(node: StageFlowNode, port: string): string | null {
  if (node.kind === "card") return node.artifactTypeId;
  return (
    node.outputs.find((item) => item.port === port)?.artifactTypeId ?? null
  );
}

function draftCard(
  node: StageFlowNode,
  role: LineageRole,
  wiredInputs: ReadonlySet<string>,
  panes: readonly LineagePaneRef[],
  graph: StageFlowGraphData,
): DraftCard {
  if (node.kind === "card") {
    return {
      node,
      role,
      inputs: [],
      outputs: [
        {
          name: "out",
          label: "",
          artifactTypeId: node.artifactTypeId,
          sequence: outputShape(node, "out", graph),
          isReview: false,
          source: node.primarySource,
          paneIds: panesForOutput(node, "out", panes, graph),
        },
      ],
      width: G.sourceWidth,
      height: G.header + G.row + G.bottom,
    };
  }
  const spec = graph.nodes.find((item) => item.id === node.nodeId)?.data.spec;
  const inputs: DraftPort[] = (spec?.inputs ?? [])
    .filter(
      (port) =>
        !portIsService(port) && wiredInputs.has(`${node.id}:${port.name}`),
    )
    .map((port) => ({
      name: port.name,
      label: port.title?.trim() || port.name,
      artifactTypeId: port.artifact_type?.id ?? null,
      sequence: port.shape === "many",
      isReview: false,
      source: null,
      paneIds: [],
    }));
  const outputs: DraftPort[] = node.outputs.map((output) => ({
    name: output.port,
    // An output a person put on the canvas reads by that card's name.
    label: output.isDecisionQueue
      ? output.label
      : (cardNameFor(node, output.port, graph) ?? output.label),
    artifactTypeId: output.artifactTypeId,
    sequence: output.isDecisionQueue
      ? false
      : outputShape(node, output.port, graph),
    isReview: output.isDecisionQueue,
    source: output.source,
    paneIds: output.isDecisionQueue
      ? panesShowing(
          { kind: "review", nodeId: node.nodeId ?? "" },
          panes,
          graph,
        )
      : panesForOutput(node, output.port, panes, graph),
  }));
  const rows = Math.max(1, inputs.length + outputs.length);
  return {
    node,
    role,
    inputs,
    outputs,
    width: G.cardWidth,
    height: G.header + rows * G.row + G.bottom,
  };
}

function emptyView(): LineageNeighbourhood {
  return {
    focusId: null,
    focusTitle: null,
    cards: [],
    pipes: [],
    tails: [],
    crumbs: [],
    width: 0,
    height: 0,
  };
}

/**
 * The pane's lineage, one hop either way from its step, placed in the
 * Stage's left-to-right columns with canvas cards, pipes and tails.
 */
export function buildLineageNeighbourhood(
  input: LineageInput,
): LineageNeighbourhood {
  const { graph, panes } = input;
  const openPanes = stageFlowOpenPanes(
    panes.map(({ id, source }) => ({ id, source })),
    graph,
  );
  const flow = buildStageFlowGraph({
    ...graph,
    openPanes,
    activePaneId: input.activePaneId,
    mode: "drawer",
    showAllSteps: false,
  });

  // A card fed by a step is a view of that step's output, not lineage.
  const fed = new Set(flow.edges.map((edge) => edge.toId));
  const lineageNodes = flow.nodes.filter(
    (node) => node.kind === "step" || !fed.has(node.id),
  );
  const nodeById = new Map(lineageNodes.map((node) => [node.id, node]));
  const edges = flow.edges.filter(
    (edge) => nodeById.has(edge.fromId) && nodeById.has(edge.toId),
  );

  const activePane = panes.find((pane) => pane.id === input.activePaneId);
  const focusId = input.focusStepId
    ? `step:${input.focusStepId}`
    : activePane
      ? paneFlowNodeId(activePane.source, graph)
      : null;
  const focus = focusId ? nodeById.get(focusId) : undefined;
  if (!focus) return emptyView();

  const up = [
    ...new Set(
      edges.filter((edge) => edge.toId === focus.id).map((e) => e.fromId),
    ),
  ];
  const down = [
    ...new Set(
      edges.filter((edge) => edge.fromId === focus.id).map((e) => e.toId),
    ),
  ].filter((id) => !up.includes(id));
  const roleOf = new Map<string, LineageRole>([[focus.id, "focus"]]);
  // Only the focus's own links are drawn as pipes: one hop either way.
  const drawnEdge = (edge: StageFlowEdge) =>
    edge.fromId === focus.id || edge.toId === focus.id;
  for (const id of up) roleOf.set(id, "upstream");
  for (const id of down) roleOf.set(id, "downstream");
  const inView = (id: string) => roleOf.has(id);

  const portEdges = portEdgesOf(graph);
  const shown = new Set(flow.nodes.map((node) => node.id));
  const wiredInputs = new Set(
    portEdges.map((edge) => `${edge.to}:${edge.toPort}`),
  );
  const pairsOf = (edge: StageFlowEdge) =>
    portPairs(edge.fromId, edge.toId, portEdges, shown);

  const drafts = new Map<string, DraftCard>();
  for (const [id, role] of roleOf) {
    drafts.set(
      id,
      draftCard(nodeById.get(id)!, role, wiredInputs, panes, graph),
    );
  }

  // Tails: what lies past the neighbours, and what else feeds or is fed by them.
  const draftTails: DraftTail[] = [];
  const linkTo = (node: StageFlowNode, port: string): LineageLink => ({
    label: dataName(node, port, graph),
    stepId: node.kind === "step" ? node.nodeId : null,
    paneIds: panesForOutput(node, port, panes, graph),
  });
  for (const edge of edges) {
    const fromIn = inView(edge.fromId);
    const toIn = inView(edge.toId);
    if (!fromIn && !toIn) continue;
    if (fromIn && toIn && drawnEdge(edge)) continue;
    const from = nodeById.get(edge.fromId)!;
    const to = nodeById.get(edge.toId)!;
    // Two neighbours on one side: the outer link of the pair is a tail, so
    // the view keeps its three columns. Upstream, the feeding one is named
    // at the other's input; downstream, the fed one at the other's output.
    const feedsInView = toIn && (!fromIn || roleOf.get(to.id) === "upstream");
    for (const pair of pairsOf(edge)) {
      const tail = {
        via: edge.viaTitles,
        artifactTypeId: outputType(from, pair.fromPort),
        sequence: outputShape(from, pair.fromPort, graph),
      };
      if (feedsInView) {
        // Something outside feeds a card in view.
        draftTails.push({
          ...tail,
          kind: roleOf.get(to.id) === "upstream" ? "in" : "side-in",
          cardId: to.id,
          port: pair.toPort,
          link: linkTo(from, pair.fromPort),
        });
      } else {
        // A card in view feeds something outside.
        draftTails.push({
          ...tail,
          kind: roleOf.get(from.id) === "downstream" ? "out" : "side-out",
          cardId: from.id,
          port: pair.fromPort,
          link: {
            label: to.title,
            stepId: to.nodeId,
            paneIds: [],
          },
        });
      }
    }
  }
  const sideCount = (cardId: string) =>
    draftTails.filter(
      (tail) =>
        tail.cardId === cardId &&
        (tail.kind === "side-in" || tail.kind === "side-out"),
    ).length;

  // Columns from the Stage's own layout, then canvas-card geometry.
  const subNodes = lineageNodes.filter((node) => inView(node.id));
  const subEdges = edges.filter(
    (edge) => inView(edge.fromId) && inView(edge.toId) && drawnEdge(edge),
  );
  const ranked = layoutStageFlowGraph({
    nodes: subNodes,
    edges: subEdges,
    collapsedPlumbingCount: 0,
  });
  const columns: string[][] = [];
  for (const node of [...ranked.nodes].sort((a, b) => a.y - b.y)) {
    (columns[node.rank] ??= []).push(node.id);
  }
  const footprint = (id: string) =>
    drafts.get(id)!.height +
    (sideCount(id) > 0 ? 6 + sideCount(id) * G.sideLine : 0);
  const columnHeight = (ids: readonly string[]) =>
    ids.reduce((sum, id) => sum + footprint(id), 0) +
    Math.max(0, ids.length - 1) * G.rowGap;
  const tallest = Math.max(0, ...columns.map((ids) => columnHeight(ids ?? [])));
  const columnWidth = (ids: readonly string[]) =>
    Math.max(0, ...ids.map((id) => drafts.get(id)!.width));

  const leftRoom = Math.max(
    0,
    ...draftTails
      .filter((tail) => tail.kind === "in")
      .map(
        (tail) =>
          labelRoom(tail.link.label, tail.link.paneIds.length > 0) +
          G.tailPipe +
          8,
      ),
  );
  const rightRoom = Math.max(
    0,
    ...draftTails
      .filter((tail) => tail.kind === "out")
      .map(
        (tail) =>
          labelRoom(tail.link.label, tail.link.paneIds.length > 0) +
          G.tailPipe +
          8,
      ),
  );

  const columnX: number[] = [];
  let cursor = G.pad + leftRoom;
  columns.forEach((ids, rank) => {
    columnX[rank] = cursor;
    cursor += columnWidth(ids ?? []) + G.colGap;
  });
  const contentRight = cursor - G.colGap;
  const top = G.pad + 8;

  const placed = new Map<string, LineageCard>();
  columns.forEach((ids, rank) => {
    let y = top + (tallest - columnHeight(ids ?? [])) / 2;
    for (const id of ids ?? []) {
      const draft = drafts.get(id)!;
      const x = columnX[rank]!;
      const rowY = (index: number) => y + G.header + (index + 0.5) * G.row;
      const inputs = draft.inputs.map((port, index) => ({
        ...port,
        direction: "input" as const,
        connected: false,
        centre: { x: x + G.portInset, y: rowY(index) },
      }));
      const outputs = draft.outputs.map((port, index) => ({
        ...port,
        direction: "output" as const,
        connected: false,
        centre: {
          x: x + draft.width - G.portInset,
          y: rowY(draft.inputs.length + index),
        },
      }));
      placed.set(id, {
        id,
        kind: draft.node.kind === "card" ? "source" : "step",
        stepId: draft.node.nodeId,
        title: draft.node.title,
        role: draft.role,
        inputs,
        outputs,
        x,
        y,
        width: draft.width,
        height: draft.height,
      });
      y += footprint(id) + G.rowGap;
    }
  });
  const rankOf = new Map(ranked.nodes.map((node) => [node.id, node.rank]));

  const connected = new Set<string>();
  const portOf = (
    card: LineageCard,
    direction: "input" | "output",
    name: string,
  ): LineagePort | undefined => {
    const list = direction === "input" ? card.inputs : card.outputs;
    return (
      list.find((port) => port.name === name) ?? list.find((p) => !p.isReview)
    );
  };

  // Pipes between cards in view, each vertical leg in its own lane.
  const laneCount = new Map<number, number>();
  const nextLane = (gap: number) => {
    const lane = laneCount.get(gap) ?? 0;
    laneCount.set(gap, lane + 1);
    return lane;
  };
  const gapX = (rank: number, lane: number) =>
    columnX[rank]! +
    columnWidth(columns[rank] ?? []) +
    G.firstLane +
    lane * G.laneStep;
  const pipes: LineagePipe[] = [];
  const pipeDrafts = subEdges.flatMap((edge) =>
    pairsOf(edge).map((pair) => ({ edge, pair })),
  );
  pipeDrafts.sort((a, b) => {
    const fromA = placed.get(a.edge.fromId)!;
    const fromB = placed.get(b.edge.fromId)!;
    return (
      (rankOf.get(a.edge.fromId) ?? 0) - (rankOf.get(b.edge.fromId) ?? 0) ||
      fromA.y - fromB.y
    );
  });
  for (const { edge, pair } of pipeDrafts) {
    const from = placed.get(edge.fromId)!;
    const to = placed.get(edge.toId)!;
    const out = portOf(from, "output", pair.fromPort);
    const into = portOf(to, "input", pair.toPort);
    if (!out || !into) continue;
    connected.add(`${from.id}:out:${out.name}`);
    connected.add(`${to.id}:in:${into.name}`);
    // Columns are upstream, focus, downstream: every pipe crosses one gap.
    const fromRank = rankOf.get(from.id) ?? 0;
    const x = gapX(fromRank, nextLane(fromRank));
    const points: Point[] = [
      out.centre,
      { x, y: out.centre.y },
      { x, y: into.centre.y },
      into.centre,
    ];
    pipes.push({
      id: `${edge.id}:${pair.fromPort}>${pair.toPort}`,
      points,
      artifactTypeId: out.artifactTypeId,
      sequence: out.sequence,
      via: edge.viaTitles,
    });
  }

  // Tails, fanned out where several share a port.
  const tails: LineageTail[] = [];
  const groups = new Map<string, DraftTail[]>();
  for (const tail of draftTails) {
    const key = `${tail.kind}:${tail.cardId}`;
    groups.set(key, [...(groups.get(key) ?? []), tail]);
  }
  for (const [, group] of groups) {
    group.forEach((tail, index) => {
      const card = placed.get(tail.cardId)!;
      const direction =
        tail.kind === "in" || tail.kind === "side-in" ? "input" : "output";
      const port = portOf(card, direction, tail.port);
      if (!port) return;
      connected.add(
        `${card.id}:${direction === "input" ? "in" : "out"}:${port.name}`,
      );
      const py = port.centre.y;
      const spread = (index - (group.length - 1) / 2) * G.sideLine;
      const below = card.y + card.height + 6 + (index + 0.5) * G.sideLine;
      let points: Point[];
      let label: Point;
      let align: "start" | "end";
      switch (tail.kind) {
        case "in": {
          const y = py + spread;
          const end = card.x - G.tailPipe;
          points = [
            { x: end, y },
            { x: card.x - 10, y },
            { x: card.x - 10, y: py },
            port.centre,
          ];
          label = { x: end - 6, y };
          align = "end";
          break;
        }
        case "out": {
          const y = py + spread;
          const end = card.x + card.width + G.tailPipe;
          points = [
            port.centre,
            { x: card.x + card.width + 10, y: py },
            { x: card.x + card.width + 10, y },
            { x: end, y },
          ];
          label = { x: end + 6, y };
          align = "start";
          break;
        }
        case "side-in": {
          points = [
            { x: card.x + 12, y: below },
            { x: card.x - 8 - index * 4, y: below },
            { x: card.x - 8 - index * 4, y: py },
            port.centre,
          ];
          label = { x: card.x + 18, y: below };
          align = "start";
          break;
        }
        case "side-out": {
          const right = card.x + card.width;
          points = [
            port.centre,
            { x: right + 8 + index * 4, y: py },
            { x: right + 8 + index * 4, y: below },
            { x: right - 12, y: below },
          ];
          label = { x: right - 18, y: below };
          align = "end";
          break;
        }
      }
      tails.push({
        id: `${tail.kind}:${tail.cardId}:${tail.port}:${index}`,
        kind: tail.kind,
        link: tail.link,
        via: tail.via,
        points,
        label,
        align,
        artifactTypeId: tail.artifactTypeId,
        sequence: tail.sequence,
      });
    });
  }

  const cards = [...placed.values()].map((card) => ({
    ...card,
    inputs: card.inputs.map((port) => ({
      ...port,
      connected: connected.has(`${card.id}:in:${port.name}`),
    })),
    outputs: card.outputs.map((port) => ({
      ...port,
      connected: connected.has(`${card.id}:out:${port.name}`),
    })),
  }));

  return {
    focusId: focus.id,
    focusTitle: focus.title,
    cards,
    pipes,
    tails,
    crumbs: crumbsTo(focus, activePane, input.focusStepId, cards, tails, pipes),
    width: contentRight + rightRoom + G.pad,
    height: top + tallest + G.pad,
  };
}

/**
 * The breadcrumb up to the focus along its first input: what feeds the step
 * before it, that step, then the pane (or, while exploring, the step).
 */
function crumbsTo(
  focus: StageFlowNode,
  activePane: LineagePaneRef | undefined,
  focusStepId: string | null | undefined,
  cards: readonly LineageCard[],
  tails: readonly LineageTail[],
  pipes: readonly LineagePipe[],
): LineageCrumb[] {
  const last: LineageCrumb = {
    label: focusStepId || !activePane ? focus.title : activePane.title,
    stepId: focus.nodeId,
  };
  const focusCard = cards.find((card) => card.id === focus.id);
  const firstInput = focusCard?.inputs[0];
  if (!firstInput) return [last];
  const atPoint = (point: Point | undefined, target: Point) =>
    point !== undefined && point.x === target.x && point.y === target.y;
  const feeding = pipes.find((pipe) =>
    atPoint(pipe.points[pipe.points.length - 1], firstInput.centre),
  );
  const parent = feeding
    ? cards.find((card) =>
        card.outputs.some((port) => atPoint(feeding.points[0], port.centre)),
      )
    : undefined;
  if (!parent) return [last];
  const parentCrumb: LineageCrumb = {
    label: parent.title,
    stepId: parent.stepId,
  };
  const parentInput = parent.inputs[0];
  const grand = parentInput
    ? tails.find(
        (tail) =>
          tail.kind === "in" &&
          atPoint(tail.points[tail.points.length - 1], parentInput.centre),
      )
    : undefined;
  return grand
    ? [
        { label: grand.link.label, stepId: grand.link.stepId },
        parentCrumb,
        last,
      ]
    : [parentCrumb, last];
}
