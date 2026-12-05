import type { GraphDefinition, NodeRegistry } from "@/lib/api";

import { registryWithProjectGraphs } from "../../authoring/project-graphs";

/**
 * Pure pieces of the Workbench session: what the person may do here, and the
 * node catalog the open Project adds to the Workspace's registry.
 */

export interface WorkbenchPermissions {
  readonly canCreateProject: boolean;
  readonly canEditProject: boolean;
  readonly canManageSecrets: boolean;
  readonly canStartRun: boolean;
  readonly canCancelRun: boolean;
  readonly canDeleteProject: boolean;
  /** Where a person who may manage tool packs goes to do it. */
  readonly managePacksHref: string | undefined;
  readonly credentialsSettingsHref: string;
}

export function workbenchPermissions(
  capabilities: readonly string[],
  workspaceSlug: string,
): WorkbenchPermissions {
  const settings = `/workspaces/${encodeURIComponent(workspaceSlug)}/settings`;
  return {
    canCreateProject: capabilities.includes("create_project"),
    canEditProject: capabilities.includes("edit_project"),
    canManageSecrets: capabilities.includes("manage_secrets"),
    canStartRun: capabilities.includes("start_run"),
    canCancelRun: capabilities.includes("cancel_run"),
    canDeleteProject: capabilities.includes("delete_project"),
    managePacksHref: capabilities.includes("manage_packs")
      ? `${settings}#tool-packs`
      : undefined,
    credentialsSettingsHref: `${settings}#credentials`,
  };
}

/**
 * What the open Project adds to the node catalog: its boundary operators and
 * one call node per sibling Graph. `key` changes only when those entries do,
 * not on every accepted command.
 */
export interface ProjectCatalog {
  readonly key: string;
  readonly graphs: readonly GraphDefinition[];
  readonly openGraphId: string | null;
}

export const EMPTY_PROJECT_CATALOG: ProjectCatalog = {
  key: "",
  graphs: [],
  openGraphId: null,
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
    ? registryWithProjectGraphs(
        apiRegistry,
        catalog.graphs,
        catalog.openGraphId,
      )
    : apiRegistry;
}

/** A saved Graph runs when it exists, the person may run it, and nothing is unsaved. */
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
