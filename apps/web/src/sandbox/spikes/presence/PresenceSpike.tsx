"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { useSearchParams } from "next/navigation";

import { Button } from "@/components/ui/button";
import { useMediaQuery } from "@/hooks/use-media-query";
import {
  CellCanvas,
  cellGraphBounds,
  type CellCanvasHandle,
} from "@/features/workbench/cell-canvas/CellCanvas";
import { CanvasLabProvider } from "@/features/workbench/cell-canvas/CanvasLabProvider";
import { cellGraphFromAuthoredDocument } from "@/features/workbench/cell-canvas/cell-document-adapter";
import { ProjectRoomPresenceStore } from "@/features/workbench/collaboration";
import type { PresenceParticipant } from "@/features/workbench/collaboration/protocol";
import { COMPACT_CANVAS_QUERY } from "@/features/workbench/shell/canvas-host/fit-obstacles";
import { PresenceCorner } from "@/features/workbench/shell/presence/PresenceCorner";
import { usePresenceFollow } from "@/features/workbench/shell/presence/usePresenceFollow";
import { cellRemotePeersFromParticipants } from "@/features/workbench/shell/workbench-cell-canvas";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  canvasNodesDocument,
  nodeFixtureRegistry,
  readNodeIds,
} from "../../fixtures/graphs/canvas-nodes";

/**
 * Presence on a fixture canvas with a fake room: no API, no socket. The buttons
 * stand in for what the other participants do.
 */

const GRAPHS: Record<string, string> = { main: "Main", report: "Report" };
const ME = "me";

const s = stylex.create({
  page: {
    position: "relative",
    height: "100svh",
    overflow: "hidden",
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
  },
  stage: { position: "absolute", inset: 0 },
  controls: {
    position: "absolute",
    zIndex: 10,
    left: "12px",
    bottom: "12px",
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
  },
});

function participant(
  sessionId: string,
  name: string,
  color: string,
  overrides: Partial<PresenceParticipant> = {},
): PresenceParticipant {
  return {
    project_room_session_id: sessionId,
    actor: { actor_id: name, display_name: name, color },
    graph_id: "main",
    presence_sequence: 1,
    cursor: null,
    selected_node_ids: [],
    selected_edge_ids: [],
    activity: null,
    activity_target_ids: [],
    transient_node_positions: [],
    ...overrides,
  };
}

function PresenceLab() {
  const params = useSearchParams();
  const theme = params.get("theme") === "dark" ? "dark" : "light";
  // On the root, so the list, which mounts on the body, takes the theme too.
  React.useEffect(() => {
    const root = document.documentElement;
    const before = root.style.colorScheme;
    root.style.colorScheme = theme;
    return () => {
      root.style.colorScheme = before;
    };
  }, [theme]);
  const compact = useMediaQuery(COMPACT_CANVAS_QUERY);
  const scene = React.useMemo(
    () =>
      cellGraphFromAuthoredDocument(
        canvasNodesDocument(readNodeIds("ask-model,schema-builder,text-input")),
        nodeFixtureRegistry,
      ),
    [],
  );
  const cards = scene.graph.cards;
  const [store] = React.useState(() => {
    const room = new ProjectRoomPresenceStore();
    const [first, second, third] = cards.map((card) => card.id);
    const on = (id: string | undefined) => (id ? [id] : []);
    room.replaceParticipants(
      [
        participant(ME, "Ada Lovelace", "indigo"),
        participant("agent-1", "Ada Lovelace", "indigo", {
          source: "agent",
          activity: "editing_node",
          activity_target_ids: on(first),
        }),
        participant("grace", "Grace Hopper", "emerald", {
          selected_node_ids: on(second),
        }),
        participant("agent-2", "Grace Hopper", "emerald", {
          source: "agent",
          selected_node_ids: on(second),
        }),
        participant("linus", "Linus Pauling", "rose", {
          graph_id: "report",
          selected_node_ids: on(third),
        }),
        participant("marie", "Marie Curie", "amber", { graph_id: null }),
        participant("rosalind", "Rosalind Franklin", "sky", {
          cursor: { x: 120, y: 520 },
        }),
      ],
      ME,
    );
    return room;
  });
  const participants = React.useSyncExternalStore(
    store.subscribe,
    () => store.getParticipants(),
    () => store.getParticipants(),
  );
  const [graphId, setGraphId] = React.useState("main");
  const [canvas, setCanvas] = React.useState<CellCanvasHandle | null>(null);
  const stage = React.useRef<HTMLDivElement>(null);
  const presence = usePresenceFollow({
    store,
    openGraphId: graphId,
    camera: canvas,
    canvasRef: stage,
    cards,
    openGraph: setGraphId,
    visible: true,
  });
  const remotePeers = React.useMemo(
    () => cellRemotePeersFromParticipants(participants, ME, graphId),
    [graphId, participants],
  );
  React.useEffect(() => {
    if (!canvas) return;
    canvas.viewportHandle.fitBounds(cellGraphBounds(cards), 0.3, 1);
  }, [canvas, cards, graphId]);

  const change = (sessionId: string, next: Partial<PresenceParticipant>) => {
    const current = store.getParticipant(sessionId);
    if (current) store.upsertParticipant({ ...current, ...next });
  };
  const step = React.useRef(0);
  const moveAgent = () => {
    step.current += 1;
    const card = cards[step.current % cards.length];
    change("agent-1", { activity_target_ids: card ? [card.id] : [] });
  };

  return (
    <div {...stylex.props(s.page)}>
      <div ref={stage} {...stylex.props(s.stage)}>
        <CellCanvas
          {...scene}
          editable={false}
          autoFitOnMount={false}
          remotePeers={remotePeers}
          remoteDragScope={graphId}
          onHandleReady={setCanvas}
        />
        <PresenceCorner
          presence={presence}
          openGraphId={graphId}
          graphName={(id) => GRAPHS[id] ?? null}
          nodeName={(id) => cards.find((card) => card.id === id)?.title ?? null}
          switchBlocked={null}
          compact={compact}
        />
      </div>
      <div data-presence-controls="" {...stylex.props(s.controls)}>
        <Button size="sm" variant="secondary" onClick={moveAgent}>
          Agent moves on
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => change("agent-1", { graph_id: "report" })}
        >
          Agent changes graph
        </Button>
        <Button
          size="sm"
          variant="secondary"
          onClick={() => store.removeParticipant("agent-1")}
        >
          Agent leaves
        </Button>
      </div>
    </div>
  );
}

export function PresenceSpike() {
  return (
    <CanvasLabProvider>
      <React.Suspense>
        <PresenceLab />
      </React.Suspense>
    </CanvasLabProvider>
  );
}
