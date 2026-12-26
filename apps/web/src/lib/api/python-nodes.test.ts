import { afterEach, expect, it, vi } from "vitest";
import {
  addPythonInput,
  applyPythonCode,
  previewPythonCode,
  pythonFailure,
  renamePythonPort,
} from "./python-nodes";

const address = { workspaceId: "ws", projectId: "saved", nodeId: "step/1" };
const observed = { observed_sequence: 11, observed_room_epoch: "epoch" };
afterEach(() => vi.unstubAllGlobals());

it("posts Python commands at the saved node with the caller's observed head", async () => {
  const send = vi
    .fn()
    .mockImplementation(() => Promise.resolve(Response.json({})));
  vi.stubGlobal("fetch", send);
  const input = {
    ...observed,
    name_hint: "rows",
    required: true,
    shape: "many",
    artifact_type: { id: "table.data", schema_version: 1 },
    connect_from: {
      from_node: "source",
      from_port: "rows",
      collection_mode: "direct",
      conversion_path: [],
    },
  } as const;
  const rename = {
    ...observed,
    direction: "input",
    old_name: "rows",
    new_name: "values",
  } as const;

  await previewPythonCode(address, { code: "draft" });
  await applyPythonCode(address, { code: "draft", ...observed });
  await addPythonInput(address, input);
  await renamePythonPort(address, rename);

  const root = "/api/v1/workspaces/ws/projects/saved/nodes/step%2F1/python/";
  expect(
    send.mock.calls.map(([url, init]) => [
      url,
      init.method,
      JSON.parse(init.body),
    ]),
  ).toEqual([
    [root + "preview", "POST", { code: "draft" }],
    [root + "apply", "POST", { code: "draft", ...observed }],
    [root + "add-input", "POST", input],
    [root + "rename-port", "POST", rename],
  ]);
});

it("reads every Python diagnostic from the server's Problem Details", async () => {
  const diagnostics = [
    {
      code: "missing_annotation",
      message: "Annotate this input.",
      line: 1,
      column: 10,
    },
    {
      code: "missing_return",
      message: "Annotate the return type.",
      line: 1,
      column: 1,
    },
  ];
  vi.stubGlobal("fetch", async () =>
    Response.json(
      {
        code: "python.invalid_python_code",
        detail: "Invalid signature",
        diagnostics,
      },
      { status: 422 },
    ),
  );

  const failure = await applyPythonCode(address, {
    code: "invalid",
    ...observed,
  }).catch(pythonFailure);

  expect(failure).toEqual({
    message: "Invalid signature",
    diagnostics,
    conflict: false,
  });
});

it("distinguishes a head conflict from an invalid signature", async () => {
  vi.stubGlobal("fetch", async () =>
    Response.json(
      { code: "project.conflict", detail: "Stale head" },
      { status: 409 },
    ),
  );

  const failure = await applyPythonCode(address, {
    code: "draft",
    ...observed,
  }).catch(pythonFailure);

  expect(failure).toMatchObject({ conflict: true, diagnostics: [] });
});
