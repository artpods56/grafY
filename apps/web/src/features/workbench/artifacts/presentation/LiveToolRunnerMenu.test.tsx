// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { LiveToolResultBar, LiveToolRunnerMenu } from "./LiveToolRunnerMenu";
import type {
  MatchedGraphTool,
  PaneToolResultPreview,
} from "./selection-tools";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mountedRoots = new Set<ReturnType<typeof createRoot>>();

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
});

async function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  await act(async () => root.render(element));
  return container;
}

function tool(
  nodeId: string,
  title: string,
  engineLabel: string | null = null,
): MatchedGraphTool {
  return {
    nodeId,
    title,
    operatorId: `op.${nodeId}`,
    engineLabel,
    binding: {
      artifactArgs: [],
      ephemeralArtifacts: [],
      configOverrides: {},
      primaryOutputPort: "out",
      primaryOutputTypeKey: null,
    },
  };
}

const detect = tool("n1", "Detect text", "Mistral OCR");
const transcribe = tool("n2", "Transcribe lines");

function buttonNamed(root: ParentNode, name: string): HTMLButtonElement {
  const match = Array.from(root.querySelectorAll("button")).find(
    (button) =>
      button.textContent?.trim() === name ||
      button.getAttribute("aria-label") === name,
  );
  if (!match) throw new Error(`expected a button named ${name}`);
  return match;
}

async function click(element: HTMLElement) {
  await act(async () => {
    element.click();
  });
}

function menuProps(
  overrides: Partial<React.ComponentProps<typeof LiveToolRunnerMenu>> = {},
): React.ComponentProps<typeof LiveToolRunnerMenu> {
  return {
    tools: [detect, transcribe],
    canStartRun: true,
    runningTool: null,
    onRunTool: vi.fn(),
    onCancel: vi.fn(),
    ...overrides,
  };
}

describe("LiveToolRunnerMenu", () => {
  it("draws nothing when no Graph step matches and none runs", () => {
    expect(
      renderToStaticMarkup(
        <LiveToolRunnerMenu {...menuProps({ tools: [] })} />,
      ),
    ).toBe("");
  });

  it("names the menu Tools, or by what the tools run on", () => {
    const plain = renderToStaticMarkup(<LiveToolRunnerMenu {...menuProps()} />);
    expect(plain).toContain("Tools");
    expect(plain).not.toContain("Run on selection");
    expect(plain).toContain('aria-haspopup="menu"');

    const counted = renderToStaticMarkup(
      <LiveToolRunnerMenu {...menuProps({ label: "3 regions" })} />,
    );
    expect(counted).toContain("3 regions");
  });

  it("runs a lone matching step from a button named after it", async () => {
    const onRunTool = vi.fn();
    const container = await mount(
      <LiveToolRunnerMenu
        {...menuProps({ tools: [detect], label: "1 region", onRunTool })}
      />,
    );
    const trigger = buttonNamed(container, "Detect text");
    expect(trigger.hasAttribute("aria-haspopup")).toBe(false);
    expect(trigger.getAttribute("data-live-tool-node")).toBe("n1");
    expect(container.textContent).not.toContain("1 region");
    const wrap = container.querySelector("[data-live-tool-menu]");
    expect(wrap?.getAttribute("title")).toBe(
      "1 region: Detect text (Mistral OCR)",
    );

    await click(trigger);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
    expect(onRunTool).toHaveBeenCalledExactlyOnceWith(detect);
  });

  it("disables a lone step and says why without run permission", async () => {
    const onRunTool = vi.fn();
    const container = await mount(
      <LiveToolRunnerMenu
        {...menuProps({ tools: [transcribe], canStartRun: false, onRunTool })}
      />,
    );
    const trigger = buttonNamed(container, "Transcribe lines");
    expect(trigger.disabled).toBe(true);
    const wrap = container.querySelector("[data-live-tool-menu]");
    expect(wrap?.getAttribute("title")).toMatch(
      /^Transcribe lines\n.*permission/,
    );

    await click(trigger);
    expect(onRunTool).not.toHaveBeenCalled();
  });

  it("disables the trigger and says why without run permission", async () => {
    const container = await mount(
      <LiveToolRunnerMenu {...menuProps({ canStartRun: false })} />,
    );
    const trigger = buttonNamed(container, "Tools");
    expect(trigger.disabled).toBe(true);
    const wrap = container.querySelector("[data-live-tool-menu]");
    expect(wrap?.getAttribute("title")).toMatch(/permission/);

    await click(trigger);
    expect(document.body.querySelector('[role="menu"]')).toBeNull();
  });

  it("lists the matching steps with their engine and runs the chosen one", async () => {
    const onRunTool = vi.fn();
    const container = await mount(
      <LiveToolRunnerMenu {...menuProps({ onRunTool })} />,
    );
    const wrap = container.querySelector("[data-live-tool-menu]");
    expect(wrap?.hasAttribute("title")).toBe(false);

    await click(buttonNamed(container, "Tools"));
    const menu = document.body.querySelector<HTMLElement>('[role="menu"]');
    if (!menu) throw new Error("expected the menu to open");
    expect(menu.getAttribute("aria-label")).toBe("Tools");

    const items = Array.from(
      menu.querySelectorAll<HTMLElement>('[role="menuitem"]'),
    );
    expect(items.map((item) => item.textContent)).toEqual([
      "Detect textMistral OCR",
      "Transcribe lines",
    ]);
    expect(items[0]?.querySelector("span.hint")?.textContent).toBe(
      "Mistral OCR",
    );
    expect(items[1]?.querySelector("span.hint")).toBeNull();

    const second = items[1];
    if (!second) throw new Error("expected a second step");
    await click(second);
    expect(onRunTool).toHaveBeenCalledTimes(1);
    expect(onRunTool).toHaveBeenCalledWith(transcribe);
  });

  it("shows the running step and stops it", async () => {
    const onCancel = vi.fn();
    const container = await mount(
      <LiveToolRunnerMenu
        {...menuProps({ tools: [], runningTool: detect, onCancel })}
      />,
    );
    const status = container.querySelector('[role="status"]');
    expect(status?.getAttribute("data-live-tool-status")).toBe("running");
    expect(status?.textContent).toBe("Running Detect text…");
    expect(container.querySelector('[aria-haspopup="menu"]')).toBeNull();

    await click(buttonNamed(container, "Stop"));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });
});

describe("LiveToolResultBar", () => {
  it("draws nothing without a result or an error", () => {
    expect(
      renderToStaticMarkup(<LiveToolResultBar onDismiss={vi.fn()} />),
    ).toBe("");
    expect(
      renderToStaticMarkup(
        <LiveToolResultBar preview={null} error={null} onDismiss={vi.fn()} />,
      ),
    ).toBe("");
  });

  it("offers the result's actions and dismisses it", async () => {
    const keep = vi.fn();
    const discard = vi.fn();
    const onPreviewDismiss = vi.fn();
    const onDismiss = vi.fn();
    const preview: PaneToolResultPreview = {
      summary: "Found 12 text lines",
      actions: [
        { id: "keep", label: "Keep regions", primary: true, onSelect: keep },
        { id: "open", label: "Open result", onSelect: discard },
      ],
      onDismiss: onPreviewDismiss,
    };
    const container = await mount(
      <LiveToolResultBar preview={preview} onDismiss={onDismiss} />,
    );
    const bar = container.querySelector('[data-live-tool-bar="preview"]');
    expect(bar?.getAttribute("role")).toBe("status");
    expect(bar?.textContent).toContain("Found 12 text lines");

    const primary = buttonNamed(container, "Keep regions");
    const secondary = buttonNamed(container, "Open result");
    expect(primary.className).toContain("primary");
    expect(secondary.className).toContain("secondary");

    await click(primary);
    await click(secondary);
    expect(keep).toHaveBeenCalledTimes(1);
    expect(discard).toHaveBeenCalledTimes(1);

    await click(buttonNamed(container, "Dismiss result"));
    expect(onPreviewDismiss).toHaveBeenCalledTimes(1);
    expect(onDismiss).not.toHaveBeenCalled();
  });

  it("puts a failure before an older result, with Retry and Dismiss", async () => {
    const onRetry = vi.fn();
    const onDismiss = vi.fn();
    const preview: PaneToolResultPreview = {
      summary: "Found 12 text lines",
      actions: [],
      onDismiss: vi.fn(),
    };
    const container = await mount(
      <LiveToolResultBar
        preview={preview}
        error="The OCR service did not answer."
        onRetry={onRetry}
        onDismiss={onDismiss}
      />,
    );
    expect(
      container.querySelector('[data-live-tool-bar="preview"]'),
    ).toBeNull();
    const alert = container.querySelector('[role="alert"]');
    expect(alert?.getAttribute("data-live-tool-bar")).toBe("error");
    expect(alert?.textContent).toContain("The OCR service did not answer.");

    await click(buttonNamed(container, "Retry"));
    await click(buttonNamed(container, "Dismiss"));
    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("leaves Retry out when there is nothing to retry", () => {
    const markup = renderToStaticMarkup(
      <LiveToolResultBar error="Failed." onDismiss={vi.fn()} />,
    );
    expect(markup).toContain('role="alert"');
    expect(markup).not.toContain("Retry");
    expect(markup).toContain('aria-label="Dismiss"');
  });
});
