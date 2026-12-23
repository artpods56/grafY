import {
  instanceKeyText,
  type InstancesChangedMessage,
  type NodeProgressMessage,
  type RoomInstanceState,
} from "./protocol";

export interface NodeProgressHistory {
  /** Inner frames, newest first. A mapped step's own count is not among them. */
  readonly entries: readonly NodeProgressMessage[];
  readonly omittedCount: number;
  readonly items: NodeProgressMessage | null;
}

type Listener = () => void;
type Schedule = (callback: Listener) => () => void;
interface StoreOptions {
  readonly projectId?: string | null;
  readonly frame?: Schedule;
  readonly fallback?: Schedule;
}
type Instances = ReadonlyMap<string, RoomInstanceState>;
type ItemsCounter = Pick<
  NodeProgressMessage,
  "computation_id" | "fingerprint" | "current" | "total"
>;
type Items = ReadonlyMap<string, ItemsCounter>;

const MAX_PROGRESS_ENTRIES = 20;
const MAX_PROGRESS_NODES = 128;

function scheduleFrame(callback: Listener) {
  if (typeof globalThis.requestAnimationFrame !== "function") return () => {};
  const frame = globalThis.requestAnimationFrame(callback);
  return () => globalThis.cancelAnimationFrame(frame);
}

function scheduleFallback(callback: Listener) {
  // A hidden tab may suspend an already requested animation frame.
  const timer = setTimeout(callback, 100);
  return () => clearTimeout(timer);
}

function latest(history: NodeProgressHistory) {
  return history.entries[0] ?? history.items;
}

function sameFrame(
  a: NodeProgressMessage | null,
  b: NodeProgressMessage | null | undefined,
) {
  if (!a || !b) return a === b;
  return (
    a.computation_id === b.computation_id &&
    a.fingerprint === b.fingerprint &&
    a.sequence === b.sequence
  );
}

function insertNodeProgress(
  history: NodeProgressHistory | undefined,
  event: NodeProgressMessage,
): NodeProgressHistory | undefined {
  const previous = history && latest(history);
  const kept =
    previous?.computation_id === event.computation_id ? history : undefined;
  if (kept && previous?.fingerprint !== event.fingerprint) return history;
  const itemsFrame =
    event.unit === "items" && event.invocation_path.length === 0;
  // Replay sends frames by arrival. Compare the pinned counter and the inner
  // ring against their own newest sequence, even if they arrive interleaved.
  const newest = itemsFrame ? kept?.items : kept?.entries[0];
  if (newest && newest.sequence >= event.sequence) return history;
  if (itemsFrame) {
    return {
      entries: kept?.entries ?? [],
      omittedCount: kept?.omittedCount ?? 0,
      items: event,
    };
  }
  const entries = [
    event,
    ...(kept?.entries ?? []).slice(0, MAX_PROGRESS_ENTRIES - 1),
  ];
  return {
    entries,
    omittedCount: event.sequence - entries.length,
    items: kept?.items ?? null,
  };
}

/** One room's bounded histories. Writes are synchronous; only delivery waits. */
export class NodeProgressStore {
  private instances?: Instances;
  private readonly histories = new Map<string, NodeProgressHistory>();
  private items: Items = new Map();
  private readonly nodes = new Map<string, Set<Listener>>();
  private readonly itemListeners = new Set<Listener>();
  private readonly dirty = new Set<string>();
  private itemsChanged = false;
  private cancel: (() => void) | null = null;

  private readonly projectId?: string | null;
  private readonly frame: Schedule;
  private readonly fallback: Schedule;
  private disposed = false;

  constructor(options: StoreOptions = {}) {
    this.projectId = options.projectId;
    this.frame = options.frame ?? scheduleFrame;
    this.fallback = options.fallback ?? scheduleFallback;
  }

  getNodeSnapshot(key: string) {
    return this.histories.get(key);
  }

  subscribeNode(key: string, listener: Listener) {
    const listeners = this.nodes.get(key) ?? new Set<Listener>();
    this.nodes.set(key, listeners);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) this.nodes.delete(key);
    };
  }

  readonly getItemsSnapshot = (): Items => this.items;

  readonly subscribeItems = (listener: Listener) => {
    this.itemListeners.add(listener);
    return () => this.itemListeners.delete(listener);
  };

  apply(event: NodeProgressMessage) {
    if (this.disposed || !this.insert(event)) return;
    if (this.cancel || (!this.dirty.size && !this.itemsChanged)) return;
    const cancelFrame = this.frame(this.flush);
    const cancelFallback = this.fallback(this.flush);
    this.cancel = () => {
      cancelFrame();
      cancelFallback();
    };
  }

  replace(replay: readonly NodeProgressMessage[] = [], instances?: Instances) {
    // React Strict Mode can reconnect the same room store after effect cleanup.
    this.disposed = false;
    this.instances = instances;
    const before = new Map(this.histories);
    this.histories.clear();
    for (const frame of replay) this.insert(frame, false);
    for (const [key, history] of before) {
      const next = this.histories.get(key);
      if (!next) {
        this.changed(key, null);
        continue;
      }
      if (!sameFrame(history.items, next.items)) continue;
      if (
        history.entries.length === next.entries.length &&
        history.entries.every((entry, i) => sameFrame(entry, next.entries[i]))
      ) {
        this.histories.set(key, history);
      } else {
        this.histories.set(key, { ...next, items: history.items });
      }
    }
    for (const [key, history] of this.histories) {
      if (history !== before.get(key)) this.changed(key, history.items);
    }
    this.flush();
  }

  evict(
    delta: Pick<InstancesChangedMessage, "changed" | "removed">,
    instances: Instances,
  ) {
    this.instances = instances;
    for (const removed of delta.removed) this.remove(instanceKeyText(removed));
    for (const instance of delta.changed) {
      const key = instanceKeyText(instance);
      const history = this.histories.get(key);
      if (!history) continue;
      if (
        instance.state !== "running" ||
        instance.fingerprint !== latest(history)?.fingerprint
      ) {
        this.remove(key);
      }
    }
    this.flush();
  }

  clear() {
    this.replace();
  }

  dispose() {
    this.clear();
    this.disposed = true;
    this.nodes.clear();
    this.itemListeners.clear();
  }

  private insert(event: NodeProgressMessage, notify = true) {
    if (
      this.projectId !== undefined &&
      event.instance.project_id !== this.projectId
    )
      return false;
    const key = instanceKeyText(event.instance);
    const instance = this.instances?.get(key);
    if (instance && instance.fingerprint !== event.fingerprint) return false;
    const history = this.histories.get(key);
    const next = insertNodeProgress(history, event);
    if (!next || next === history) return false;
    this.histories.delete(key);
    this.histories.set(key, next);
    if (notify) this.changed(key, next.items);
    if (this.histories.size > MAX_PROGRESS_NODES) {
      const oldest = this.histories.keys().next();
      if (!oldest.done) {
        if (notify) this.remove(oldest.value);
        else this.histories.delete(oldest.value);
      }
    }
    return true;
  }

  private remove(key: string) {
    if (this.histories.delete(key)) this.changed(key, null);
  }

  private changed(key: string, items: NodeProgressMessage | null) {
    if (this.nodes.has(key)) this.dirty.add(key);
    const previous = this.items.get(key) ?? null;
    if (previous === items) return;
    if (
      previous &&
      items &&
      previous.computation_id === items.computation_id &&
      previous.fingerprint === items.fingerprint &&
      previous.current === items.current &&
      previous.total === items.total
    )
      return;
    const next = new Map(this.items);
    if (items) next.set(key, items);
    else next.delete(key);
    this.items = next;
    this.itemsChanged = true;
  }

  private readonly flush = () => {
    this.cancel?.();
    this.cancel = null;
    const keys = [...this.dirty];
    const itemsChanged = this.itemsChanged;
    this.dirty.clear();
    this.itemsChanged = false;
    for (const key of keys) {
      this.nodes.get(key)?.forEach((listener) => listener());
    }
    if (itemsChanged) this.itemListeners.forEach((listener) => listener());
  };
}
