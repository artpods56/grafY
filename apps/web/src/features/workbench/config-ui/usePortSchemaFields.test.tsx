// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig, type Cache } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { usePortSchemaFields } from "./usePortSchemaFields";
import type { PortSchemaFieldState } from "./schema-fields";
import type { PortTableSource, TableColumnFetchScope } from "./table-columns";

const api = vi.hoisted(() => ({
  getInstanceResult: vi.fn(),
  fetchArtifactJsonPayload: vi.fn(),
}));

vi.mock("@/lib/api/runs", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/runs")>()),
  getInstanceResult: api.getInstanceResult,
}));
vi.mock("@/lib/api/artifacts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api/artifacts")>()),
  fetchArtifactJsonPayload: api.fetchArtifactJsonPayload,
}));

const SCOPE: TableColumnFetchScope = {
  workspaceId: "ws-1",
  projectId: "proj-1",
  graphId: "main",
  refreshToken: 0,
};

function edgeSource(
  nodeId: string,
  label: string,
  fingerprint = "fp-1",
): PortTableSource {
  return {
    kind: "edge",
    sourceLabel: label,
    producerNodeId: nodeId,
    producerPort: "json_schema",
    producerResultFingerprint: fingerprint,
  };
}

describe("usePortSchemaFields", () => {
  let host: HTMLDivElement;
  let root: Root;
  let cache: Cache;
  let latest: PortSchemaFieldState | null;

  beforeEach(() => {
    Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
    api.getInstanceResult.mockReset();
    api.fetchArtifactJsonPayload.mockReset();
    cache = new Map();
    latest = null;
    host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
  });

  function Probe({ source }: { source: PortTableSource }) {
    latest = usePortSchemaFields(source, SCOPE);
    return null;
  }

  async function render(source: PortTableSource) {
    await act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => cache, shouldRetryOnError: false }}>
          <Probe source={source} />
        </SWRConfig>,
      );
    });
  }

  it("never shows producer A's fields after rewiring to producer B whose instance fails or is loading", async () => {
    api.getInstanceResult.mockImplementation(
      async (_ws: string, _proj: string, key: { node_id: string }) => {
        if (key.node_id === "producer-a") {
          return {
            created_at: "2026-01-01T00:00:00Z",
            result_fingerprint: "fp-a",
            instance: {
              key: {
                graph_id: "main",
                node_id: "producer-a",
                call_path: [],
                map_index: null,
              },
              state: "fresh",
            },
            outputs: {
              json_schema: {
                artifact_id: "art-a",
                artifact_type: "json.schema",
                schema_version: 1,
              },
            },
          };
        }
        throw new Error("Producer B unavailable");
      },
    );
    api.fetchArtifactJsonPayload.mockResolvedValue({
      value: JSON.stringify({
        type: "object",
        properties: {
          entities: { type: "array", items: { type: "object" } },
          title: { type: "string" },
        },
      }),
    });

    await render(edgeSource("producer-a", "Builder A", "fp-a"));
    expect(latest).toEqual({
      status: "ready",
      sourceLabel: "Builder A",
      fields: { arrays: ["entities"], repeatables: ["title"] },
    });

    // Rewire to producer B with the same output port whose fetch rejects.
    await render(edgeSource("producer-b", "Builder B", "fp-b"));
    expect(latest).toEqual({
      status: "error",
      sourceLabel: "Builder B",
      message: "Producer B unavailable",
    });
  });
});
