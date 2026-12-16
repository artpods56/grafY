// @vitest-environment jsdom

import * as React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CellCanvasHandle } from "../../cell-canvas/CellCanvas";
import type { CellCardModel } from "../../cell-canvas/cell-model";
import {
  ProjectRoomPresenceStore,
  type PresenceParticipant,
} from "../../collaboration";
import { cleanup, click, render } from "../dialogs/test-render";
import { PresenceCorner } from "./PresenceCorner";
import { usePresenceFollow } from "./usePresenceFollow";

const CARDS = [
  { id: "near", col: 0, row: 0, widthCells: 10, heightCells: 6 },
  { id: "far", col: 900, row: 900, widthCells: 10, heightCells: 6 },
].map((card) => ({
  ...card,
  title: card.id === "near" ? "Load table" : "Geocode",
  ports: [],
})) as unknown as CellCardModel[];

function agent(
  overrides: Partial<PresenceParticipant> = {},
): PresenceParticipant {
  return {
    project_room_session_id: "agent",
    actor: { actor_id: "ada", display_name: "Ada", color: "teal" },
    source: "agent",
    graph_id: "main",
    presence_sequence: 1,
    cursor: null,
    selected_node_ids: [],
    selected_edge_ids: [],
    activity: "editing_node",
    activity_target_ids: ["near"],
    transient_node_positions: [],
    ...overrides,
  };
}

const me = (): PresenceParticipant =>
  agent({
    project_room_session_id: "me",
    source: "browser",
    activity: null,
    activity_target_ids: [],
  });

let view = { x: 0, y: 0, zoom: 1 };
const camera = {
  viewCenter: () => ({ ...view }),
  viewAt: vi.fn((x: number, y: number, zoom: number) => {
    view = { x, y, zoom };
    return view;
  }),
  fitCards: vi.fn(),
};
const openGraph = vi.fn();

function Harness({ store }: { store: ProjectRoomPresenceStore }) {
  const canvasRef = React.useRef<HTMLDivElement>(null);
  const presence = usePresenceFollow({
    store,
    openGraphId: "main",
    camera: camera as unknown as CellCanvasHandle,
    canvasRef,
    cards: CARDS,
    openGraph,
    visible: true,
  });
  return (
    <div ref={canvasRef} data-testid="canvas">
      <PresenceCorner
        presence={presence}
        openGraphId="main"
        graphName={(id) => (id === "report" ? "Report" : null)}
        nodeName={(id) => CARDS.find((card) => card.id === id)?.title ?? null}
        switchBlocked={null}
      />
    </div>
  );
}

function button(name: RegExp): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((item) =>
    name.test(item.getAttribute("aria-label") ?? item.textContent ?? ""),
  );
  if (!found) throw new Error(`No button ${name}`);
  return found;
}

async function frames(count = 4) {
  await React.act(async () => {
    for (let index = 0; index < count; index += 1) {
      await new Promise((resolve) => requestAnimationFrame(resolve));
    }
  });
}

async function mount(...others: PresenceParticipant[]) {
  const store = new ProjectRoomPresenceStore();
  store.replaceParticipants([me(), ...others], "me");
  render(<Harness store={store} />);
  await frames();
  return store;
}

async function openList() {
  click(button(/in this project/));
  await frames();
}

async function followAgent() {
  await openList();
  click(button(/^Follow your agent$/));
  await frames();
}

const chip = () => document.querySelector('[role="status"]')?.textContent;

beforeEach(() => {
  view = { x: 0, y: 0, zoom: 1 };
  vi.clearAllMocks();
  // One step per glide, so a move is done in a frame.
  window.matchMedia = ((query: string) => ({
    matches: query.includes("reduced-motion"),
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  Element.prototype.getBoundingClientRect = () =>
    ({ width: 1000, height: 800, left: 0, top: 0 }) as DOMRect;
});
afterEach(cleanup);

describe("PresenceCorner", () => {
  it("draws nothing while the local person is alone", async () => {
    await mount();
    expect(document.querySelector("button")).toBeNull();
  });

  it("tells the local person's agent from them, with what it is doing", async () => {
    await mount(agent());
    expect(button(/in this project/).getAttribute("aria-label")).toBe(
      "1 other in this project: your agent",
    );
    await openList();
    expect(button(/^Your agent/).textContent).toContain("Editing Load table");
    expect(
      document.querySelectorAll('[data-participant-kind="agent"]').length,
    ).toBeGreaterThan(0);
  });

  it("counts the people past the first four", async () => {
    await mount(
      ...[1, 2, 3, 4, 5, 6].map((n) =>
        agent({ project_room_session_id: `agent-${n}` }),
      ),
    );
    expect(button(/in this project/).textContent).toBe("+2");
  });

  it("never moves the camera unasked, and once for a jump", async () => {
    const store = await mount(agent());
    React.act(() =>
      store.upsertParticipant(agent({ activity_target_ids: ["far"] })),
    );
    await frames();
    expect(camera.viewAt).not.toHaveBeenCalled();
    expect(camera.fitCards).not.toHaveBeenCalled();

    await openList();
    click(button(/^Your agent/));
    await frames();
    expect(camera.fitCards).toHaveBeenCalledTimes(1);
    expect(camera.fitCards.mock.calls[0]?.[0]).toEqual(["far"]);
    expect(chip()).toBeUndefined();
  });

  it("follows on request and keeps the local zoom", async () => {
    view = { x: 100, y: 50, zoom: 0.7 };
    const store = await mount(agent());
    await followAgent();
    expect(chip()).toBe("Following your agent");
    expect(camera.viewAt).not.toHaveBeenCalled();

    React.act(() =>
      store.upsertParticipant(agent({ activity_target_ids: ["far"] })),
    );
    await frames();
    expect(camera.viewAt).toHaveBeenCalled();
    expect(view.zoom).toBe(0.7);
    expect(view.x).toBeGreaterThan(1000);
  });

  it.each([
    [
      "Escape",
      () =>
        window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
    ],
    [
      "a wheel on the canvas",
      () =>
        document
          .querySelector('[data-testid="canvas"]')
          ?.dispatchEvent(new Event("wheel", { bubbles: true })),
    ],
    ["the stop button", () => button(/^Stop following your agent$/).click()],
  ])("stops on %s", async (_name, exit) => {
    await mount(agent());
    await followAgent();
    await React.act(async () => void exit());
    expect(chip()).toBeUndefined();
  });

  it("stops when the camera was moved some other way", async () => {
    const store = await mount(agent());
    await followAgent();
    view = { x: 4000, y: 10, zoom: 1 };
    React.act(() =>
      store.upsertParticipant(agent({ activity_target_ids: ["far"] })),
    );
    await frames();
    expect(chip()).toBeUndefined();
    expect(view.x).toBe(4000);
  });

  it("offers the way to another Graph instead of opening it", async () => {
    const store = await mount(agent());
    await followAgent();
    React.act(() => store.upsertParticipant(agent({ graph_id: "report" })));
    await frames();
    expect(chip()).toBe("Your agent is on Report");
    expect(openGraph).not.toHaveBeenCalled();
    click(button(/^Go there$/));
    expect(openGraph).toHaveBeenCalledWith("report");
  });

  it("goes with the person when their session ends", async () => {
    const store = await mount(agent());
    await followAgent();
    React.act(() => void store.removeParticipant("agent"));
    await frames();
    expect(chip()).toBeUndefined();
    expect(document.querySelector("button")).toBeNull();
  });
});
