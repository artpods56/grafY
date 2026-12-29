import type { NodeFieldOptions } from "@/lib/api/contract";

/**
 * The choices one card's config fields can offer, listed against what that card
 * currently holds.
 *
 * `scope` stands for the card's secret slots: bind a different key and it
 * changes, and every listing cached under the old one is dropped.
 */
export interface FieldOptionsSource {
  scope: string;
  refreshOnOpen?: boolean;
  list: (fieldName: string, includeAll: boolean) => Promise<NodeFieldOptions>;
}

const MAX_CACHED_FIELDS = 32;
const optionCache = new Map<string, NodeFieldOptions>();

/** The last listing for one card field, or nothing once it went stale. */
export function cachedFieldOptions(key: string): NodeFieldOptions | undefined {
  return optionCache.get(key);
}

/** Only a listing that worked is worth repeating to the next focus. */
export function rememberFieldOptions(
  key: string,
  result: NodeFieldOptions,
): void {
  if (result.status !== "ok" || result.curated) return;
  if (optionCache.has(key)) {
    optionCache.delete(key);
  } else if (optionCache.size >= MAX_CACHED_FIELDS) {
    const oldest = optionCache.keys().next().value;
    if (oldest !== undefined) optionCache.delete(oldest);
  }
  optionCache.set(key, result);
}

/** Test hook: the cache outlives one mount, so cases have to separate. */
export function clearFieldOptionCache(): void {
  optionCache.clear();
  pending.clear();
  pickerRequests.clear();
}

type Listener = (listing: NodeFieldOptions | undefined) => void;

const listeners = new Map<string, Set<Listener>>();
const pending = new Map<string, Promise<NodeFieldOptions>>();
const pickerRequests = new Map<string, Promise<NodeFieldOptions>>();

/** A curated picker can omit metadata. Dependents read the complete listing,
 * also populated by successful uncurated picker requests. */
export function observeOptions(key: string, listener: Listener) {
  const group = listeners.get(key) ?? new Set<Listener>();
  group.add(listener);
  listeners.set(key, group);
  return () => {
    group.delete(listener);
    if (!group.size) listeners.delete(key);
  };
}

export function loadOptions(
  key: string,
  list: (includeAll: boolean) => Promise<NodeFieldOptions>,
  includeAll: boolean,
  refresh: boolean,
): Promise<NodeFieldOptions> {
  // A picker that refreshes preferences can return just a curated subset.
  // It must neither consume nor displace an in-flight full catalogue.
  const curatedPicker = !includeAll && refresh;
  const requests = curatedPicker ? pickerRequests : pending;
  if (!refresh) {
    const request = pending.get(key);
    if (request) return request;
    const cached = cachedFieldOptions(key);
    if (cached) return Promise.resolve(cached);
  }
  if (!curatedPicker) pickerRequests.delete(key);
  const next = list(includeAll);
  requests.set(key, next);
  function finish(result?: NodeFieldOptions) {
    if (requests.get(key) !== next) return;
    requests.delete(key);
    if (result?.curated) return;
    if (curatedPicker && pending.has(key) && result?.status !== "ok") return;
    pending.delete(key);
    optionCache.delete(key);
    if (result) rememberFieldOptions(key, result);
    for (const listener of listeners.get(key) ?? []) listener(result);
  }
  void next.then(finish, () => finish());
  return next;
}
