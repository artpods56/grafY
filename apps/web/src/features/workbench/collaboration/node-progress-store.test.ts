import { describe, expect, it, vi } from "vitest";
import { NodeProgressStore } from "./node-progress-store";
import {
  instanceKeyText,
  type NodeProgressMessage,
  type RoomInstanceState,
} from "./protocol";

const instance: RoomInstanceState = {
  project_id: "project",
  graph_id: "graph",
  call_path: ["scan"],
  node_id: "ocr",
  map_index: null,
  fingerprint: "current",
  state: "running",
  error: null,
  last_result_fingerprint: null,
};
const key = instanceKeyText(instance);
const frame: NodeProgressMessage = {
  protocol_version: 2,
  type: "node.progress",
  instance,
  fingerprint: instance.fingerprint,
  computation_id: "first",
  sequence: 1,
  current: null,
  total: null,
  message: "Reading",
  invocation_path: [1],
};
const items: NodeProgressMessage = {
  ...frame,
  unit: "items",
  invocation_path: [],
  current: 1,
  total: 120,
};

function scheduler() {
  const pending = new Set<() => void>();
  const schedule = vi.fn((callback: () => void) => {
    pending.add(callback);
    return () => pending.delete(callback);
  });
  return { schedule, pending, tick: () => [...pending].forEach((fn) => fn()) };
}

function setup() {
  const raf = scheduler();
  const timer = scheduler();
  const store = new NodeProgressStore({
    projectId: instance.project_id,
    frame: raf.schedule,
    fallback: timer.schedule,
  });
  const node = vi.fn();
  const mapped = vi.fn();
  store.subscribeNode(key, node);
  store.subscribeItems(mapped);
  return { store, raf, timer, node, mapped };
}

describe("NodeProgressStore", () => {
  it("retains a burst synchronously and delivers once per frame", () => {
    const { store, raf, timer, node, mapped } = setup();

    store.apply(items);
    for (let sequence = 2; sequence <= 100; sequence++) {
      store.apply({ ...frame, sequence });
    }

    const history = store.getNodeSnapshot(key);
    expect(history?.entries.map((entry) => entry.sequence)).toEqual(
      Array.from({ length: 20 }, (_, i) => 100 - i),
    );
    expect(history?.omittedCount).toBe(80);
    expect(history?.items).toBe(items);
    expect(store.getItemsSnapshot().get(key)).toBe(items);
    expect(node).not.toHaveBeenCalled();
    expect(mapped).not.toHaveBeenCalled();
    expect(raf.schedule).toHaveBeenCalledTimes(1);
    expect(timer.schedule).toHaveBeenCalledTimes(1);

    raf.tick();

    expect(node).toHaveBeenCalledTimes(1);
    expect(mapped).toHaveBeenCalledTimes(1);
    expect(timer.pending.size).toBe(0);
  });

  it("isolates inner messages from pinned counts and other nodes", () => {
    const { store, raf, node, mapped } = setup();
    const other = { ...instance, call_path: [] };
    const otherKey = instanceKeyText(other);
    store.replace([items, { ...frame, instance: other }]);
    const unrelated = vi.fn();
    store.subscribeNode(otherKey, unrelated);
    const before = store.getNodeSnapshot(otherKey);
    const counts = store.getItemsSnapshot();
    vi.clearAllMocks();

    store.apply({ ...frame, unit: "items" });
    raf.tick();

    expect(node).toHaveBeenCalledTimes(1);
    expect(unrelated).not.toHaveBeenCalled();
    expect(mapped).not.toHaveBeenCalled();
    expect(store.getItemsSnapshot()).toBe(counts);
    expect(store.getNodeSnapshot(otherKey)).toBe(before);
  });

  it("rejects stale frames independently for each slot and guards the instance fingerprint", () => {
    const { store, raf } = setup();
    store.replace(
      [
        { ...frame, sequence: 8 },
        { ...items, sequence: 3 },
      ],
      new Map([[key, instance]]),
    );
    const before = store.getNodeSnapshot(key);

    store.apply({
      ...frame,
      sequence: 9,
      instance: { ...instance, project_id: "other" },
    });
    store.apply({ ...frame, sequence: 8 });
    store.apply({ ...frame, sequence: 7 });
    store.apply({ ...items, sequence: 2 });
    store.apply({ ...frame, sequence: 9, fingerprint: "wrong" });
    store.apply({ ...items, computation_id: "old", fingerprint: "wrong" });

    expect(store.getNodeSnapshot(key)).toBe(before);
    expect(raf.schedule).not.toHaveBeenCalled();

    store.apply({ ...items, sequence: 4, current: 2 });

    expect(store.getNodeSnapshot(key)?.items?.current).toBe(2);
    expect(store.getNodeSnapshot(key)?.entries).toBe(before?.entries);
  });

  it("advances the pinned sequence without publishing the same count twice", () => {
    const { store, raf, mapped } = setup();
    store.replace([items]);
    const counts = store.getItemsSnapshot();
    mapped.mockClear();

    store.apply({ ...items, sequence: 2 });
    raf.tick();

    expect(store.getNodeSnapshot(key)?.items?.sequence).toBe(2);
    expect(store.getItemsSnapshot()).toBe(counts);
    expect(mapped).not.toHaveBeenCalled();
  });

  it("starts over when the computation changes, including dropping the pinned count", () => {
    const { store, raf, mapped } = setup();
    store.replace([items, { ...frame, sequence: 50 }]);
    mapped.mockClear();
    const next = { ...frame, computation_id: "second" };

    store.apply(next);
    raf.tick();

    expect(store.getNodeSnapshot(key)).toEqual({
      entries: [next],
      items: null,
      omittedCount: 0,
    });
    expect(store.getItemsSnapshot().size).toBe(0);
    expect(mapped).toHaveBeenCalledTimes(1);
  });

  it("evicts the least recently updated of 128 nodes, including its count", () => {
    const { store, raf, node, mapped } = setup();
    const other = (i: number) => ({ ...instance, node_id: String(i) });
    store.apply({ ...frame, instance: other(0) });
    store.apply(items);
    for (let i = 1; i < 127; i++) store.apply({ ...frame, instance: other(i) });
    store.apply({ ...frame, instance: other(0), sequence: 2 });
    raf.tick();
    vi.clearAllMocks();

    store.apply({ ...frame, instance: other(127) });
    raf.tick();

    expect(store.getNodeSnapshot(key)).toBeUndefined();
    expect(store.getNodeSnapshot(instanceKeyText(other(0)))).toBeDefined();
    expect(store.getItemsSnapshot().size).toBe(0);
    expect(node).toHaveBeenCalledTimes(1);
    expect(mapped).toHaveBeenCalledTimes(1);
  });

  it("preserves snapshots for identical replay and only updates the inner stream when it differs", () => {
    const { store, mapped, node } = setup();
    store.replace([items, frame]);
    const history = store.getNodeSnapshot(key);
    const counts = store.getItemsSnapshot();
    vi.clearAllMocks();

    store.replace([{ ...items }, { ...frame }]);

    expect(store.getNodeSnapshot(key)).toBe(history);
    expect(node).not.toHaveBeenCalled();

    store.replace([{ ...items }, frame, { ...frame, sequence: 2 }]);

    expect(node).toHaveBeenCalledTimes(1);
    expect(store.getItemsSnapshot()).toBe(counts);
    expect(mapped).not.toHaveBeenCalled();
  });

  it.each(["replace", "evict", "clear", "dispose"] as const)(
    "flushes pending changes immediately on %s and cancels both callbacks",
    (operation) => {
      const { store, raf, timer, node, mapped } = setup();
      store.apply(items);

      if (operation === "replace") store.replace([frame]);
      else if (operation === "evict")
        store.evict({ changed: [], removed: [instance] }, new Map());
      else store[operation]();

      expect(node).toHaveBeenCalledTimes(1);
      expect(mapped).toHaveBeenCalledTimes(1);
      expect(store.getNodeSnapshot(key)?.entries[0]).toBe(
        operation === "replace" ? frame : undefined,
      );
      expect(store.getItemsSnapshot().size).toBe(0);
      expect(raf.pending.size).toBe(0);
      expect(timer.pending.size).toBe(0);

      if (operation === "dispose") store.apply(frame);
      raf.tick();
      timer.tick();

      expect(node).toHaveBeenCalledTimes(1);
      expect(mapped).toHaveBeenCalledTimes(1);
      expect(raf.schedule).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    { ...instance, state: "fresh" as const },
    { ...instance, fingerprint: "updated" },
  ])(
    "drops finished or superseded progress while keeping unrelated histories",
    (changed) => {
      const { store } = setup();
      const other = { ...instance, node_id: "other" };
      store.replace([frame, { ...frame, instance: other }]);
      const before = store.getNodeSnapshot(instanceKeyText(other));

      store.evict(
        { changed: [changed], removed: [] },
        new Map([[key, changed]]),
      );

      expect(store.getNodeSnapshot(key)).toBeUndefined();
      expect(store.getNodeSnapshot(instanceKeyText(other))).toBe(before);
    },
  );

  it("falls back to the timer while animation frames are suspended", () => {
    const { store, raf, timer, node } = setup();
    store.apply(frame);

    timer.tick();

    expect(node).toHaveBeenCalledTimes(1);
    expect(raf.pending.size).toBe(0);

    store.apply({ ...frame, sequence: 2 });
    raf.tick();

    expect(node).toHaveBeenCalledTimes(2);
    expect(timer.pending.size).toBe(0);
  });

  it("keeps active subscribers notifying after clear and reconnect", () => {
    const { store, raf, node, mapped } = setup();
    store.apply(items);
    store.clear();
    node.mockClear();
    mapped.mockClear();

    store.replace([items]);
    store.apply({ ...frame, sequence: 2 });
    raf.tick();

    expect(node).toHaveBeenCalledTimes(2);
    expect(mapped).toHaveBeenCalledTimes(1);
    expect(store.getNodeSnapshot(key)?.entries[0]?.sequence).toBe(2);
  });
});
