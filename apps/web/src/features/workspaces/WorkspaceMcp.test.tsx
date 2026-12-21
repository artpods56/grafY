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

it("clears copy feedback when the snippet changes and reports a refused write", async () => {
  const writeText = vi
    .fn()
    .mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(new Error("denied"));
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { writeText },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  await React.act(async () => root.render(<WorkspaceMcp />));
  const copy = () =>
    host.querySelector<HTMLButtonElement>('[aria-label="Copy snippet"]')!;
  try {
    await React.act(async () => copy().click());

    expect(host.textContent).toContain("Copied");

    await React.act(async () =>
      Array.from(host.querySelectorAll<HTMLElement>('[role="radio"]'))
        .find((el) => el.textContent === "Codex")!
        .click(),
    );

    expect(host.textContent).not.toContain("Copied");

    await React.act(async () => copy().click());

    expect(host.textContent).toContain("Select the text and copy it manually");
    expect(host.textContent).toContain("[mcp_servers.grafy]");
  } finally {
    React.act(() => root.unmount());
    host.remove();
  }
});
