"use client";

import * as React from "react";

/**
 * Which Library folders are collapsed: a device-local presentation preference.
 * Expansion defaults to open, so only the exceptions are stored and a folder
 * that appears later starts expanded.
 */
const COLLAPSED_FOLDERS_KEY = "grafy-library-folders-collapsed";

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function readStored(): string | null {
  try {
    return window.localStorage.getItem(COLLAPSED_FOLDERS_KEY);
  } catch {
    return null;
  }
}

function writeStored(value: string): void {
  try {
    window.localStorage.setItem(COLLAPSED_FOLDERS_KEY, value);
  } catch {
    // Ignore storage errors.
  }
}

export function useCollapsedFolderKeys(): [
  Set<string>,
  (key: string, collapsed: boolean) => void,
] {
  const collapsed = React.useSyncExternalStore(
    subscribe,
    readCollapsedKeys,
    () => EMPTY_KEYS,
  );

  const setCollapsed = React.useCallback((key: string, next: boolean) => {
    const keys = new Set(readCollapsedKeys());
    if (next) keys.add(key);
    else keys.delete(key);
    writeStored(JSON.stringify([...keys]));
    for (const listener of listeners) listener();
  }, []);

  return [collapsed, setCollapsed];
}

const EMPTY_KEYS = new Set<string>();
let collapsedCache: { raw: string | null; keys: Set<string> } | null = null;

function readCollapsedKeys(): Set<string> {
  const raw = readStored();
  if (collapsedCache?.raw === raw) return collapsedCache.keys;
  const keys = new Set<string>(raw === null ? [] : parseKeys(raw));
  collapsedCache = { raw, keys };
  return keys;
}

function parseKeys(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((key): key is string => typeof key === "string")
      : [];
  } catch {
    return [];
  }
}
