"use client";

import * as React from "react";
import useSWR from "swr";
import { type Credential } from "@/lib/api";
import { getProjectNodeSecrets } from "@/lib/api/projects";
import {
  nodeSecretInputs,
  reconciledNodeSecretStatuses,
  type WorkflowNodeSecretStatuses,
} from "../../authoring/node-secrets";
import type { PaneLiveToolGraph, ToolSecretStatuses } from "./types";

/** The open Graph already owns a listing. Only read sibling status metadata
 * while reviewing, and only for Graphs that declare credential slots. */
export function useLiveToolCredentials({
  workspaceId,
  projectId,
  graphId,
  projectGraphs,
  registry,
  credentials,
  nodeSecretStatuses,
  active,
  sequence,
}: Pick<
  PaneLiveToolGraph,
  "projectId" | "graphId" | "projectGraphs" | "registry"
> & {
  workspaceId: string;
  credentials: readonly Credential[];
  nodeSecretStatuses: Readonly<Record<string, WorkflowNodeSecretStatuses>>;
  active: boolean;
  sequence?: number;
}) {
  const revision = JSON.stringify(
    credentials.map((c) => [c.id, c.updated_at, c.usable]),
  );
  const siblings = React.useMemo(() => {
    if (!active || !registry) return [];
    return (projectGraphs ?? []).flatMap((graph) => {
      if (graph.id === graphId) return [];
      const slots = graph.document.nodes.flatMap((node) => {
        const spec = registry.nodes.find(
          (s) =>
            s.operator_id === node.operator_id &&
            s.operator_version === node.operator_version,
        );
        return spec && nodeSecretInputs(spec).length
          ? [{ id: node.id, spec }]
          : [];
      });
      return slots.length ? [{ id: graph.id, slots }] : [];
    });
  }, [active, registry, projectGraphs, graphId]);
  const { data } = useSWR(
    projectId && siblings.length
      ? ([
          "live-tool-credentials",
          workspaceId,
          projectId,
          siblings.map((graph) => graph.id),
          sequence,
          revision,
        ] as const)
      : null,
    async ([, workspace, project]) => {
      const listings = await Promise.all(
        siblings.map(async (graph) => {
          const response = await getProjectNodeSecrets(
            workspace,
            project,
            graph.id,
          );
          if (response.project_id !== project || response.graph_id !== graph.id)
            throw new Error("Unexpected credential status scope");
          const statuses = Object.fromEntries(
            graph.slots.map(({ id, spec }) => [
              id,
              reconciledNodeSecretStatuses(spec, id, response.secrets),
            ]),
          );
          return [graph.id, statuses] as const;
        }),
      );
      return Object.fromEntries(listings);
    },
  );
  const secretStatusesByGraph: ToolSecretStatuses = React.useMemo(
    () => ({ ...data, ...(graphId ? { [graphId]: nodeSecretStatuses } : {}) }),
    [data, graphId, nodeSecretStatuses],
  );
  return { secretStatusesByGraph, secretStatusesRevision: revision };
}
