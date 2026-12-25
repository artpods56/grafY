import type { NodeRegistry } from "@/lib/api";

import {
  authoredGraphDocument,
  emptyCanvasDocument,
} from "../../authoring/graph-document";
import type { GraphCanvas } from "../../authoring/graph-interface";
import { registryWithProjectGraphs } from "../../authoring/project-graphs";
import { withSettingsParam } from "../../routes";

/**
 * Pure pieces of the Workbench session: what the person may do here, and the
 * node catalog the open Project adds to the Workspace's registry.
 */

export interface WorkbenchPermissions {
  readonly canCreateProject: boolean;
  readonly canEditProject: boolean;
  readonly canSubmitDecisions: boolean;
  readonly canManageSecrets: boolean;
  readonly canStartRun: boolean;
  readonly canCancelRun: boolean;
  readonly canDeleteProject: boolean;
  readonly canManagePacks: boolean;
  /**
   * The card links into Settings: this Project's own address with
   * `?settings=`, so the canvas host opens the overlay in place (15b) and a
   * new-tab click still lands on the overlay. Packs only for who may manage them.
   */
  readonly packsSettingsHref: string | undefined;
  readonly credentialsSettingsHref: string;
}

export function workbenchPermissions(
  capabilities: readonly string[],
  projectPath: string,
  useMode = false,
): WorkbenchPermissions {
  const canManagePacks = !useMode && capabilities.includes("manage_packs");
  return {
    canCreateProject: !useMode && capabilities.includes("create_project"),
    canEditProject: !useMode && capabilities.includes("edit_project"),
    canSubmitDecisions: capabilities.includes("submit_decisions"),
    canManageSecrets: !useMode && capabilities.includes("manage_secrets"),
    canStartRun: !useMode && capabilities.includes("start_run"),
    canCancelRun: !useMode && capabilities.includes("cancel_run"),
    canDeleteProject: !useMode && capabilities.includes("delete_project"),
    canManagePacks,
    packsSettingsHref: canManagePacks
      ? withSettingsParam(projectPath, "packs")
      : undefined,
    credentialsSettingsHref: withSettingsParam(projectPath, "keys"),
  };
}

/**
 * What the open Project adds to the node catalog: one call node per Graph on
 * its canvas. `key` changes only when those entries do, not on every accepted
 * command (`projectCatalogKey`).
 */
export interface ProjectCatalog {
  readonly key: string;
  readonly canvas: GraphCanvas;
}

export const EMPTY_PROJECT_CATALOG: ProjectCatalog = {
  key: "",
  canvas: authoredGraphDocument({ name: "", document: emptyCanvasDocument() }),
};

/** The catalog to hold next: the one held while the entries are the same. */
export function nextProjectCatalog(
  held: ProjectCatalog,
  offered: ProjectCatalog,
): ProjectCatalog {
  return held.key === offered.key ? held : offered;
}

/**
 * The registry the canvas hydrates against: the API's plus what the Project
 * adds. Nothing the Project adds is a registered operator.
 */
export function projectRegistry(
  apiRegistry: NodeRegistry | undefined,
  catalog: ProjectCatalog,
): NodeRegistry | undefined {
  return apiRegistry
    ? registryWithProjectGraphs(apiRegistry, catalog.canvas)
    : apiRegistry;
}

/** A saved Project runs when it exists, the person may run it, and nothing is unsaved. */
export function canRunSavedGraph({
  hasActiveGraph,
  canStartRun,
  projectEditsTrusted,
  isDirty,
}: {
  hasActiveGraph: boolean;
  canStartRun: boolean;
  projectEditsTrusted: boolean;
  isDirty: boolean;
}): boolean {
  return hasActiveGraph && canStartRun && projectEditsTrusted && !isDirty;
}
