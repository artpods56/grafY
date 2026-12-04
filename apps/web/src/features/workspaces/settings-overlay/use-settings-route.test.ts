import { describe, expect, it } from "vitest";

import {
  createHistoryParamWriter,
  type HistoryParamEnvironment,
} from "@/lib/url/history-param";

import { createSettingsRouteActions } from "./use-settings-route";

const ORIGIN = "https://grafy.example";

function fakeHistory(initial: string) {
  const entries = [`${ORIGIN}${initial}`];
  let index = 0;
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  const environment: HistoryParamEnvironment = {
    location: {
      get href() {
        return entries[index] ?? "";
      },
    },
    history: {
      pushState(_state, _unused, url) {
        calls.push(`push ${String(url)}`);
        entries.splice(index + 1);
        entries.push(`${ORIGIN}${String(url)}`);
        index = entries.length - 1;
      },
      replaceState(_state, _unused, url) {
        calls.push(`replace ${String(url)}`);
        entries[index] = `${ORIGIN}${String(url)}`;
      },
      back() {
        calls.push("back");
        go(-1);
      },
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    },
  };
  function go(delta: number) {
    index = Math.min(entries.length - 1, Math.max(0, index + delta));
    for (const listener of listeners) listener();
  }
  const path = () => environment.location.href.slice(ORIGIN.length);
  return { environment, calls, go, path, depth: () => entries.length };
}

function setup(initial: string) {
  const fake = fakeHistory(initial);
  const actions = createSettingsRouteActions(
    createHistoryParamWriter("settings", fake.environment),
    fake.environment,
  );
  return { ...fake, actions };
}

describe("the settings route", () => {
  it("pushes one entry to open and replaces it to change section", () => {
    const { actions, calls, path } = setup("/workspaces/a/projects?graph=g");
    actions.open("keys");
    actions.select("packs");
    expect(calls).toEqual([
      "push /workspaces/a/projects?graph=g&settings=keys",
      "replace /workspaces/a/projects?graph=g&settings=packs",
    ]);
    expect(path()).toBe("/workspaces/a/projects?graph=g&settings=packs");
  });

  it("closes by going back over its own entry, from either level", () => {
    const { actions, calls, path, depth } = setup("/workspaces/a/projects");
    actions.open("general");
    actions.select("tokens");
    actions.close();
    expect(calls.at(-1)).toBe("back");
    expect(path()).toBe("/workspaces/a/projects");
    expect(depth()).toBe(2);
  });

  it("closes by replace on a page loaded with Settings open", () => {
    const { actions, calls, path } = setup(
      "/workspaces/a/projects?settings=keys",
    );
    actions.close();
    expect(calls).toEqual(["replace /workspaces/a/projects"]);
    expect(path()).toBe("/workspaces/a/projects");
  });

  it("toggles: opens General when closed, closes when open", () => {
    const { actions, path } = setup("/workspaces/a/projects");
    actions.toggle();
    expect(path()).toBe("/workspaces/a/projects?settings=general");
    actions.toggle();
    expect(path()).toBe("/workspaces/a/projects");
  });

  it("treats the provider param as one-shot", () => {
    const { actions, calls, path } = setup("/workspaces/a/projects");
    actions.open("keys", { provider: "mistral" });
    expect(path()).toBe(
      "/workspaces/a/projects?settings=keys&provider=mistral",
    );
    expect(actions.consumeProvider()).toBe("mistral");
    expect(path()).toBe("/workspaces/a/projects?settings=keys");
    expect(actions.consumeProvider()).toBeNull();
    expect(calls.filter((call) => call.startsWith("replace"))).toHaveLength(1);
    // The entry stays Settings' own, so closing still goes back.
    actions.close();
    expect(calls.at(-1)).toBe("back");
  });
});
