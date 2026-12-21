// @vitest-environment jsdom

import * as React from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const select = vi.hoisted(() => vi.fn());
vi.mock("./settings-overlay/use-settings-route", () => ({
  useSettingsRouteActions: () => ({ select }),
}));

import {
  WorkspaceMcp,
  mcpClientSnippet,
  mcpConnectPrompt,
  mcpEndpoint,
} from "./WorkspaceMcp";

const ENDPOINT = "https://grafy.example/api/mcp";

describe("MCP connection snippets", () => {
  it("serves the endpoint under the gateway's /api", () => {
    expect(mcpEndpoint("https://grafy.example")).toBe(ENDPOINT);
  });

  it("never puts a token in a snippet", () => {
    for (const client of ["claude-code", "codex", "json"] as const) {
      const snippet = mcpClientSnippet(client, ENDPOINT);
      expect(snippet).toContain(ENDPOINT);
      expect(snippet).toContain("GRAFY_PAT");
    }
  });

  it("writes the other-clients snippet as valid JSON", () => {
    expect(JSON.parse(mcpClientSnippet("json", ENDPOINT))).toEqual({
      mcpServers: {
        grafy: {
          type: "http",
          url: ENDPOINT,
          headers: { Authorization: "Bearer ${GRAFY_PAT}" },
        },
      },
    });
  });
});

describe("MCP connect prompt", () => {
  it("names the endpoint, reads the token from the environment and verifies", () => {
    const prompt = mcpConnectPrompt(ENDPOINT);
    expect(prompt).toContain(ENDPOINT);
    expect(prompt).toContain("GRAFY_PAT");
    expect(prompt).toContain("get_workspace");
    expect(prompt).toContain(mcpClientSnippet("claude-code", ENDPOINT));
    expect(prompt).toContain(mcpClientSnippet("codex", ENDPOINT));
  });
});

describe("WorkspaceMcp", () => {
  afterEach(() => {
    document.body.replaceChildren();
    vi.clearAllMocks();
  });

  const writeText = vi.fn().mockResolvedValue(undefined);

  it("clears the snippet confirmation when the client changes", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await React.act(async () => root.render(<WorkspaceMcp />));
    const snippet = container.querySelector<HTMLButtonElement>(
      '[aria-label="Copy snippet"]',
    )!;
    const codex = [
      ...container.querySelectorAll<HTMLElement>("[role=radio]"),
    ].find((el) => el.textContent === "Codex")!;

    await React.act(async () => snippet.click());

    expect(container.textContent).toContain("Copied");

    await React.act(async () => codex.click());

    expect(container.textContent).not.toContain("Copied");
    await React.act(async () => root.unmount());
  });

  it("shows the full selectable prompt when the clipboard fails", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    writeText.mockRejectedValueOnce(new Error("denied"));
    await React.act(async () => root.render(<WorkspaceMcp />));
    const copy = [...container.querySelectorAll("button")].find(
      (el) => el.textContent === "Copy prompt for your AI client",
    )!;

    await React.act(async () => copy.click());

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn’t copy the prompt",
    );
    expect(container.querySelector("pre")?.textContent).toBe(
      mcpConnectPrompt(mcpEndpoint(window.location.origin)),
    );
    await React.act(async () => root.unmount());
  });

  it("shows this origin's endpoint, switches clients and opens access tokens", async () => {
    const container = document.createElement("div");
    document.body.append(container);
    const root = createRoot(container);
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText },
    });
    await React.act(async () => root.render(<WorkspaceMcp />));

    expect(container.textContent).toContain(
      `${window.location.origin}/api/mcp`,
    );
    expect(container.textContent).toContain("claude mcp add");

    const codex = [
      ...container.querySelectorAll<HTMLElement>("[role=radio]"),
    ].find((el) => el.textContent === "Codex");
    await React.act(async () => codex?.click());
    expect(container.textContent).toContain("[mcp_servers.grafy]");

    const open = [...container.querySelectorAll("button")].find(
      (el) => el.textContent === "Open access tokens",
    );
    await React.act(async () => open?.click());
    expect(select).toHaveBeenCalledWith("tokens");

    const copy = [...container.querySelectorAll("button")].find(
      (el) => el.textContent === "Copy prompt for your AI client",
    );
    await React.act(async () => copy?.click());
    expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining(`${window.location.origin}/api/mcp`),
    );
    expect(container.textContent).toContain("Prompt copied");
    await React.act(async () => root.unmount());
  });
});
