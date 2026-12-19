// @vitest-environment jsdom

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { GraphDefinition } from "@/lib/api";
import { ApiError } from "@/lib/api/client";

import {
  buildGeoNamesToolGraphDocument,
  buildSgkpToolGraphDocument,
  SGKP_NODE_IDS,
} from "../authoring/place-lookup-graph";
import { nodeSpecFixture } from "../test-fixtures";
import type { PlaceLookupProvisionOptions } from "./stage/DecisionQueueBridge";
import {
  bindPlaceLookupAccount,
  usePlaceLookupProvisioning,
  type UsePlaceLookupProvisioningInput,
} from "./use-place-lookup-provisioning";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const api = vi.hoisted(() => ({
  getProjectNodeSecrets: vi.fn(),
  setSharedBinding: vi.fn(),
}));

vi.mock("@/lib/api/projects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/projects")>()),
  getProjectNodeSecrets: api.getProjectNodeSecrets,
}));
vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  setSharedBinding: api.setSharedBinding,
}));

const address = {
  workspaceId: "ws",
  projectId: "project",
  graphId: "tool",
  nodeId: "geonames-lookup",
};

function listing(
  slot: Partial<{
    configured: boolean;
    deployment_default_available: boolean;
  }> = {},
  headSequence = 7,
) {
  return {
    project_id: "project",
    graph_id: "tool",
    head_sequence: headSequence,
    secrets: [
      {
        node_id: "geonames-lookup",
        name: "username",
        configured: false,
        deployment_default_available: false,
        ...slot,
      },
    ],
  };
}

const roots: Root[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) React.act(() => root.unmount());
  vi.resetAllMocks();
});

describe("bindPlaceLookupAccount", () => {
  it("binds the chosen Workspace credential at the committed head", async () => {
    api.getProjectNodeSecrets.mockResolvedValue(listing());
    await bindPlaceLookupAccount(address, "cred-1");
    expect(api.setSharedBinding).toHaveBeenCalledWith(
      { ...address, name: "username" },
      {
        mode: "credential",
        credential_id: "cred-1",
        expected_head_sequence: 7,
      },
    );
  });

  it("binds the deployment's own account when none is chosen", async () => {
    api.getProjectNodeSecrets.mockResolvedValue(
      listing({ deployment_default_available: true }),
    );
    await bindPlaceLookupAccount(address, null);
    expect(api.setSharedBinding).toHaveBeenCalledWith(
      { ...address, name: "username" },
      { mode: "deployment_default", expected_head_sequence: 7 },
    );
  });

  it("leaves a configured slot, or one with nothing to bind, alone", async () => {
    api.getProjectNodeSecrets.mockResolvedValue(listing({ configured: true }));
    await bindPlaceLookupAccount(address, "cred-1");
    api.getProjectNodeSecrets.mockResolvedValue(listing());
    await bindPlaceLookupAccount(address, null);
    expect(api.setSharedBinding).not.toHaveBeenCalled();
  });

  it("reads the head again once when it moved under the write", async () => {
    api.getProjectNodeSecrets
      .mockResolvedValueOnce(listing({}, 7))
      .mockResolvedValueOnce(listing({}, 8));
    api.setSharedBinding
      .mockRejectedValueOnce(new ApiError(409, "moved"))
      .mockResolvedValueOnce({ configured: true });
    await bindPlaceLookupAccount(address, "cred-1");
    expect(api.setSharedBinding).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.objectContaining({ expected_head_sequence: 8 }),
    );
  });

  it("refuses a listing for another Graph", async () => {
    api.getProjectNodeSecrets.mockResolvedValue({
      ...listing(),
      graph_id: "other",
    });
    await expect(bindPlaceLookupAccount(address, "cred-1")).rejects.toThrow(
      "The GeoNames API key slot is unavailable.",
    );
  });
});

describe("usePlaceLookupProvisioning", () => {
  const sgkpSpec = nodeSpecFixture({
    operator_id: "gis.sgkp.lookup",
    operator_version: 1,
    title: "SGKP lookup",
  });

  function provisioner(
    overrides: Partial<UsePlaceLookupProvisioningInput> = {},
  ) {
    const input: UsePlaceLookupProvisioningInput = {
      workspaceId: "ws",
      projectId: "project",
      graphs: [],
      geonamesSpec: null,
      sgkpSpec,
      submitRoomBatch: vi.fn(async () => undefined),
      refreshSavedGraphs: vi.fn(),
      onBindingFailed: vi.fn(),
      ...overrides,
    };
    let provision:
      | ((
          options: PlaceLookupProvisionOptions,
        ) => Promise<{ graphId: string; nodeId: string }>)
      | null = null;
    function Harness() {
      provision = usePlaceLookupProvisioning(input);
      return null;
    }
    const root = createRoot(document.createElement("div"));
    roots.push(root);
    React.act(() => root.render(React.createElement(Harness)));
    return {
      input,
      provision: (options: PlaceLookupProvisionOptions) => {
        if (!provision) throw new Error("the hook never rendered");
        return provision(options);
      },
    };
  }

  const graphNamed = (name: string) => ({ name }) as GraphDefinition;

  it("adds an SGKP Graph in one command and binds no key", async () => {
    const { input, provision } = provisioner();
    const created = await provision({
      provider: "sgkp",
      scope: "powiat_name",
      matchMode: "starts_with",
      radiusKm: null,
      withNear: false,
    });
    expect(created.nodeId).toBe(SGKP_NODE_IDS.lookup);
    expect(input.submitRoomBatch).toHaveBeenCalledExactlyOnceWith([
      {
        kind: "add_graph",
        graph_id: created.graphId,
        name: "SGKP lookup",
        document: buildSgkpToolGraphDocument({
          spec: sgkpSpec,
          scope: "powiat_name",
          matchMode: "starts_with",
          radiusKm: null,
          includeUnlocalized: true,
          withNear: false,
        }),
      },
    ]);
    expect(input.refreshSavedGraphs).toHaveBeenCalledOnce();
    expect(api.getProjectNodeSecrets).not.toHaveBeenCalled();
    expect(api.setSharedBinding).not.toHaveBeenCalled();
    expect(input.onBindingFailed).not.toHaveBeenCalled();
  });

  it("names the next SGKP Graph after the ones the Project has", async () => {
    const { input, provision } = provisioner({
      graphs: [graphNamed("Seats"), graphNamed("SGKP lookup")],
    });
    await provision({ provider: "sgkp", radiusKm: 25 });
    expect(input.submitRoomBatch).toHaveBeenCalledExactlyOnceWith([
      expect.objectContaining({ kind: "add_graph", name: "SGKP lookup 2" }),
    ]);
    const commands = vi.mocked(input.submitRoomBatch).mock.calls[0]?.[0] ?? [];
    const added = commands[0];
    if (added?.kind !== "add_graph") throw new Error("no Graph was added");
    expect(added.document).toEqual(
      buildSgkpToolGraphDocument({
        spec: sgkpSpec,
        radiusKm: 25,
        includeUnlocalized: true,
        withNear: true,
      }),
    );
  });

  it("still adds a GeoNames Graph and binds its API key", async () => {
    api.getProjectNodeSecrets.mockImplementation(
      async (_ws: string, _project: string, graphId: string) => ({
        ...listing(),
        graph_id: graphId,
      }),
    );
    const { input, provision } = provisioner();
    const created = await provision({ radiusKm: 25, credentialId: "cred-1" });
    expect(input.submitRoomBatch).toHaveBeenCalledExactlyOnceWith([
      {
        kind: "add_graph",
        graph_id: created.graphId,
        name: "GeoNames lookup",
        document: buildGeoNamesToolGraphDocument({
          spec: null,
          radiusKm: 25,
          withNear: true,
        }),
      },
    ]);
    expect(api.setSharedBinding).toHaveBeenCalledWith(
      expect.objectContaining({ graphId: created.graphId, name: "username" }),
      expect.objectContaining({ mode: "credential", credential_id: "cred-1" }),
    );
  });

  it("refuses before the Project is saved", async () => {
    const { input, provision } = provisioner({ projectId: null });
    await expect(
      provision({ provider: "sgkp", radiusKm: null }),
    ).rejects.toThrow("Save the Project before adding a lookup.");
    expect(input.submitRoomBatch).not.toHaveBeenCalled();
  });
});
