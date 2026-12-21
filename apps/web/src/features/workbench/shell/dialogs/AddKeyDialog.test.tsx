// @vitest-environment jsdom

import { act } from "react";
import { afterEach, expect, it, vi } from "vitest";

import { AddKeyDialog, type AddKeyTarget } from "./AddKeyDialog";
import { button, cleanup, render } from "./test-render";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("copies the request as shown without naming a workspace role", async () => {
  const writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
  const target: AddKeyTarget = {
    engineNodeId: "engine-1",
    engineTitle: "Vision OCR",
    secretName: "api_key",
    spec: {
      pack_slugs: [],
      task_slugs: [],
      role: "operator",
      operator_id: "test.operator",
      operator_version: 1,
      plugin_slug: "test",
      origin: "builtin",
      title: "Vision OCR",
      description: "Vision OCR",
      catalog_visible: true,
      runnable: true,
      config_schema: {},
      input_schema: {},
      output_schema: {},
      inputs: [],
      outputs: [],
    },
  };
  render(
    <AddKeyDialog
      target={target}
      workspaceId="w"
      workspaceName="Atlas"
      canManage={false}
      onSaved={vi.fn()}
      onOpenChange={vi.fn()}
    />,
  );

  await act(async () => button("Copy request").click());

  const request = "Could you add a Vision OCR API key to Atlas?";
  expect(document.body.textContent).toContain(request);
  expect(writeText).toHaveBeenCalledExactlyOnceWith(request);
});
