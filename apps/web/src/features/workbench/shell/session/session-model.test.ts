import { describe, expect, it } from "vitest";

import type { NodeRegistry } from "@/lib/api";
import {
  authoredGraphDocument,
  emptyCanvasDocument,
} from "../../authoring/graph-document";
import { registryWithProjectGraphs } from "../../authoring/project-graphs";
import {
  canRunSavedGraph,
  EMPTY_PROJECT_CATALOG,
  nextProjectCatalog,
  projectRegistry,
  workbenchPermissions,
  type ProjectCatalog,
} from "./session-model";

const API_REGISTRY: NodeRegistry = {
  areas: [],
  tasks: [],
  packs: [],
  plugins: [],
  artifact_types: [],
  artifact_conversions: [],
  nodes: [],
};

describe("workbenchPermissions", () => {
  it("reads each capability and builds the settings links", () => {
    expect(
      workbenchPermissions(
        [
          "create_project",
          "edit_project",
          "submit_decisions",
          "manage_secrets",
          "start_run",
          "cancel_run",
          "delete_project",
          "manage_packs",
        ],
        "/workspaces/team%20a/projects/p",
      ),
    ).toEqual({
      canCreateProject: true,
      canEditProject: true,
      canSubmitDecisions: true,
      canManageSecrets: true,
      canStartRun: true,
      canCancelRun: true,
      canDeleteProject: true,
      canManagePacks: true,
      packsSettingsHref: "/workspaces/team%20a/projects/p?settings=packs",
      credentialsSettingsHref: "/workspaces/team%20a/projects/p?settings=keys",
    });
  });

  it("withholds everything a viewer lacks, but keeps the credentials link", () => {
    const viewer = workbenchPermissions([], "/workspaces/team/projects/new");
    expect(viewer.canEditProject).toBe(false);
    expect(viewer.canSubmitDecisions).toBe(false);
    expect(viewer.canStartRun).toBe(false);
    expect(viewer.canManagePacks).toBe(false);
    expect(viewer.packsSettingsHref).toBeUndefined();
    expect(viewer.credentialsSettingsHref).toBe(
      "/workspaces/team/projects/new?settings=keys",
    );
  });

  it("allows review independently of editing and blocks author actions in Use", () => {
    const href = "/workspaces/team/projects/p";
    const reviewer = workbenchPermissions(["submit_decisions"], href, true);
    expect(reviewer.canSubmitDecisions).toBe(true);
    expect(reviewer.canEditProject).toBe(false);
    const author = [
      "create_project",
      "edit_project",
      "manage_packs",
      "manage_secrets",
      "start_run",
      "cancel_run",
      "delete_project",
    ];
    expect(
      workbenchPermissions([...author, "submit_decisions"], href, true),
    ).toEqual(reviewer);
    expect(workbenchPermissions(author, href).canSubmitDecisions).toBe(false);
  });
});

describe("the Project catalog", () => {
  const offered: ProjectCatalog = {
    key: "graph-1",
    canvas: authoredGraphDocument({
      name: "Project",
      document: emptyCanvasDocument(),
    }),
  };

  it("keeps the held catalog while its key is the same", () => {
    const sameKey: ProjectCatalog = { ...offered };
    expect(nextProjectCatalog(offered, sameKey)).toBe(offered);
    expect(nextProjectCatalog(EMPTY_PROJECT_CATALOG, offered)).toBe(offered);
  });

  it("adds the Project's entries to the API registry once it has loaded", () => {
    expect(projectRegistry(undefined, offered)).toBeUndefined();
    expect(projectRegistry(API_REGISTRY, offered)).toEqual(
      registryWithProjectGraphs(API_REGISTRY, offered.canvas),
    );
  });
});

describe("canRunSavedGraph", () => {
  const ready = {
    hasActiveGraph: true,
    canStartRun: true,
    projectEditsTrusted: true,
    isDirty: false,
  };

  it("needs a saved, trusted, clean Graph and the right to run", () => {
    expect(canRunSavedGraph(ready)).toBe(true);
    expect(canRunSavedGraph({ ...ready, hasActiveGraph: false })).toBe(false);
    expect(canRunSavedGraph({ ...ready, canStartRun: false })).toBe(false);
    expect(canRunSavedGraph({ ...ready, projectEditsTrusted: false })).toBe(
      false,
    );
    expect(canRunSavedGraph({ ...ready, isDirty: true })).toBe(false);
  });
});
