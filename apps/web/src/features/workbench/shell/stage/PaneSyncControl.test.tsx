// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { PaneSyncControl } from "./PaneSyncControl";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

describe("PaneSyncControl", () => {
  const roots: Root[] = [];

  afterEach(() => {
    for (const root of roots.splice(0)) act(() => root.unmount());
    document.body.replaceChildren();
  });

  async function mount(element: React.ReactElement) {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    roots.push(root);
    await act(async () => root.render(element));
    return container;
  }

  it("names the current mode on its trigger", () => {
    const markup = renderToStaticMarkup(
      <PaneSyncControl mode="pinned" onModeChange={() => {}} />,
    );
    expect(markup).toContain('aria-label="Linked selection: Pinned"');
    expect(markup).toContain('data-pane-sync="pinned"');
    expect(markup).toContain("Pinned");
    expect(markup).toContain('title="Hold current linked items"');
  });

  it("tints Follow only while the pane is receiving", () => {
    const quiet = renderToStaticMarkup(
      <PaneSyncControl mode="follow" onModeChange={() => {}} />,
    );
    const receiving = renderToStaticMarkup(
      <PaneSyncControl mode="follow" onModeChange={() => {}} receiving />,
    );
    const className = (markup: string) =>
      /<button[^>]*class="([^"]*)"/.exec(markup)?.[1];
    expect(className(quiet)).not.toBe(className(receiving));
    expect(receiving).toContain("data-pane-sync-receiving");
  });

  it("offers the four modes with their hints and reports a new one", async () => {
    const onModeChange = vi.fn();
    const container = await mount(
      <PaneSyncControl mode="follow" onModeChange={onModeChange} />,
    );
    const trigger = container.querySelector("button");
    if (!trigger) throw new Error("Missing trigger");
    await act(async () => trigger.click());

    const items = [
      ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
    ];
    expect(items.map((item) => item.textContent)).toEqual([
      "FollowHighlight & focus linked items",
      "FilterShow only linked items",
      "PinnedHold current linked items",
      "OffIndependent of other panes",
    ]);
    expect(items[0]?.getAttribute("aria-checked")).toBe("true");

    await act(async () => items[1]!.click());
    expect(onModeChange).toHaveBeenCalledWith("filter");
  });
});
