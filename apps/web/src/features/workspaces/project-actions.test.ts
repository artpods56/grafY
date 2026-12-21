// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  copyName,
  copyProjectRemote,
  copyTargets,
  deleteProjectRemote,
  downloadProjectFile,
  projectActionPermissions,
  projectFileName,
  renameProjectRemote,
} from "./project-actions";

const api = vi.hoisted(() => ({
  archiveProject: vi.fn(),
  assignProjectFolder: vi.fn(),
  copyProject: vi.fn(),
  deleteProject: vi.fn(),
  exportProject: vi.fn(),
  getCollaborativeHead: vi.fn(),
  starProject: vi.fn(),
  submitProjectCommand: vi.fn(),
}));

vi.mock("@/lib/api/projects", () => api);
vi.mock("@/features/workbench/authoring/uuid", () => {
  let next = 0;
  return { createUuid: () => `uuid-${(next += 1)}` };
});

const head = {
  checkpoint_revision: 2,
  checkpoint_sequence: 7,
  collaboration_sequence: 7,
  document: { graphs: [] },
  name: "Signal map",
  project_id: "project-1",
  room_epoch: "epoch-1",
  updated_at: "2026-08-01T00:00:00Z",
};
const project = { id: "project-1", name: "Signal map" };

beforeEach(() => {
  vi.clearAllMocks();
  api.getCollaborativeHead.mockResolvedValue(head);
  api.copyProject.mockResolvedValue({ id: "copy-1", name: "Signal map copy" });
});

describe("project actions", () => {
  it("renames through the live journal with a createUuid command id", async () => {
    await renameProjectRemote("ws-1", project, "Field notes");
    expect(api.submitProjectCommand).toHaveBeenCalledWith("ws-1", "project-1", {
      command_id: expect.stringMatching(/^uuid-/),
      room_epoch: "epoch-1",
      observed_sequence: 7,
      commands: [
        {
          kind: "rename_project",
          name: "Field notes",
          expected_name: "Signal map",
        },
      ],
    });
  });

  it("deletes at the observed head", async () => {
    await deleteProjectRemote("ws-1", project);
    expect(api.deleteProject).toHaveBeenCalledWith("ws-1", "project-1", {
      expectedRoomEpoch: "epoch-1",
      expectedSequence: 7,
    });
  });

  it("duplicates as “{name} copy” and copies elsewhere under the same name", async () => {
    await copyProjectRemote("ws-1", project, "ws-1");
    expect(api.copyProject).toHaveBeenLastCalledWith(
      "ws-1",
      expect.objectContaining({
        source_workspace_id: "ws-1",
        source_project_id: "project-1",
        expected_room_epoch: "epoch-1",
        expected_sequence: 7,
        name: "Signal map copy",
      }),
    );
    await copyProjectRemote("ws-1", project, "ws-2");
    expect(api.copyProject).toHaveBeenLastCalledWith(
      "ws-2",
      expect.objectContaining({ name: null }),
    );
  });

  it("keeps a copy's name within the server cap", () => {
    expect(copyName("a".repeat(200))).toHaveLength(160);
  });

  it("keeps a complete supplementary character beside the copy suffix", () => {
    const prefix = "a".repeat(154);

    const copy = copyName(`${prefix}😀x`);

    expect(copy).toBe(`${prefix}😀 copy`);
  });

  it("names a portable file safely and downloads a version by revision", async () => {
    expect(projectFileName(' a/b: "c" ')).toBe("a-b- -c-.grafy.json");
    expect(projectFileName("   ")).toBe("project.grafy.json");
    api.exportProject.mockResolvedValue({ name: "Map" });
    URL.createObjectURL = vi.fn(() => "blob:x");
    URL.revokeObjectURL = vi.fn();
    await downloadProjectFile("ws-1", "project-1", "Map", 3);
    expect(api.exportProject).toHaveBeenCalledWith("ws-1", "project-1", {
      revision: 3,
    });
  });

  it("derives permissions and copy targets from capabilities", () => {
    expect(projectActionPermissions(["view_project"])).toEqual({
      canEdit: false,
      canDuplicate: false,
      canDelete: false,
    });
    const workspaces = [
      { id: "ws-1", capabilities: ["create_project", "checkpoint_project"] },
      { id: "ws-2", capabilities: ["create_project", "checkpoint_project"] },
      { id: "ws-3", capabilities: ["view_project"] },
    ];
    expect(copyTargets(workspaces, "ws-1").map((w) => w.id)).toEqual(["ws-2"]);
  });
});
