import type { CellDockedJoin } from "./cell-contracts";
import { detectCellDockedJoins } from "./cell-docking";
import type {
  CellCardModel,
  CellPipeModel,
  CellRoutingOptions,
} from "./cell-model";
import { routeCellGraph } from "./cell-router";

// A fixed property list makes the key independent of how each pipe was built.
// The enclosing arrays still preserve the router's traversal order.
const PIPE_FIELDS = [
  "id",
  "sourceCardId",
  "sourcePortId",
  "targetCardId",
  "targetPortId",
  "enabled",
  "projectionLabel",
  "conversionLabel",
  "collectionMode",
  "sourcePortLabel",
  "incompatible",
  "removeLabel",
  "color",
  "sequence",
  "sourceSequence",
  "targetSequence",
] satisfies (keyof CellPipeModel | keyof CellDockedJoin)[];

/**
 * Port shape determines the sequence flags and service ports override the
 * artifact type's color. Docking also returns the complete undocked pipes,
 * so keep their metadata and the router's traversal order in the key.
 */
export function routingGeometrySignature(
  cards: readonly CellCardModel[],
  pipes: readonly CellPipeModel[],
  punched: boolean,
  routing: CellRoutingOptions,
): string {
  return JSON.stringify(
    [
      punched,
      routing.exits,
      routing.underCards,
      routing.depth,
      cards.map((card) => [
        card.id,
        card.col,
        card.row,
        card.widthCells,
        card.heightCells,
        card.ports.map((port) => [
          port.id,
          port.direction,
          port.rowOffset,
          port.shape,
          port.artifactTypeId,
          port.kind,
        ]),
      ]),
      pipes,
    ],
    PIPE_FIELDS,
  );
}

export interface CachedRestingRoutes {
  readonly signature: string;
  readonly docking: ReturnType<typeof detectCellDockedJoins>;
  readonly layout: ReturnType<typeof routeCellGraph>;
}

export function computeRestingRoutes(
  previous: CachedRestingRoutes | null,
  cards: readonly CellCardModel[],
  pipes: readonly CellPipeModel[],
  resolvePortColor: Parameters<typeof detectCellDockedJoins>[1],
  punched: boolean,
  routing: CellRoutingOptions,
): CachedRestingRoutes {
  const signature = routingGeometrySignature(cards, pipes, punched, routing);
  if (previous?.signature === signature) return previous;

  const docking = detectCellDockedJoins({ cards, pipes }, resolvePortColor, {
    punched,
  });
  const layout = routeCellGraph(
    { cards, pipes: docking.routablePipes },
    routing,
  );
  for (const [id, route] of docking.seamRoutes) layout.pipes.set(id, route);
  return { signature, docking, layout };
}

type ConnectedPorts = ReadonlyMap<string, ReadonlySet<string>>;

function sameMembers(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const key of a) {
    if (!b.has(key)) return false;
  }
  return true;
}

export function stabilizeConnectedPorts(
  previous: ConnectedPorts | null,
  next: ConnectedPorts,
): ConnectedPorts {
  if (!previous || previous === next) return next;
  let unchanged = previous.size === next.size;
  const connected = new Map<string, ReadonlySet<string>>();
  for (const [id, ports] of next) {
    const prior = previous.get(id);
    if (prior && sameMembers(prior, ports)) {
      connected.set(id, prior);
    } else {
      unchanged = false;
      connected.set(id, ports);
    }
  }
  return unchanged ? previous : connected;
}
