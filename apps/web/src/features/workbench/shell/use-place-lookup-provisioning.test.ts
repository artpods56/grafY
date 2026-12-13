import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api/client";

import { bindPlaceLookupAccount } from "./use-place-lookup-provisioning";

const api = vi.hoisted(() => ({
  getProjectNodeSecrets: vi.fn(),
  setSharedBinding: vi.fn(),
}));

vi.mock("@/lib/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api")>();
  return {
    ...actual,
    getProjectNodeSecrets: api.getProjectNodeSecrets,
    setSharedBinding: api.setSharedBinding,
  };
});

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

afterEach(() => {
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
      "The GeoNames account slot is unavailable.",
    );
  });
});
