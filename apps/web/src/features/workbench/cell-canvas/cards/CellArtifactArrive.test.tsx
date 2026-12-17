// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { ArtifactCardSurfaceData } from "../cell-contracts";
import type { CellCardModel } from "../cell-model";
import { CellArtifactCard } from "./CellArtifactCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

const CARD: CellCardModel = {
  id: "viewer-1",
  kind: "artifact",
  title: "Table",
  subtitle: "From output",
  col: 0,
  row: 0,
  widthCells: 11,
  heightCells: 6,
  ports: [
    {
      id: "artifact-card-output",
      name: "artifact",
      direction: "output",
      rowOffset: 5,
      artifactTypeId: "table.data",
      shape: "one",
    },
  ],
  resizable: true,
};

function producerTableSurface(artifactId: string): ArtifactCardSurfaceData {
  return {
    kind: "artifact",
    previewKind: "table",
    artifactTypeId: "table.data",
    typeLabel: "Table",
    producerLinked: true,
    artifact: {
      artifact_id: artifactId,
      artifact_type: "table.data",
      schema_version: 1,
    },
    tableHeaders: ["name"],
    tableRows: [["value"]],
  };
}

function plate(): HTMLElement {
  const found = document.querySelector<HTMLElement>("[data-artifact-preview]");
  if (!found) throw new Error("artifact preview not rendered");
  return found;
}

describe("CellArtifactCard producer replacement", () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    // jsdom ships no matchMedia: stub it so motion is allowed and the
    // arrive animation runs.
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
    }) as unknown as typeof window.matchMedia;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await React.act(async () => {
      root.unmount();
    });
    host.remove();
  });

  it("settles in the artifact a producer lands instead of cutting to it", async () => {
    const renderCard = (surface: ArtifactCardSurfaceData) =>
      root.render(
        <SWRConfig value={{ provider: () => new Map() }}>
          <CellArtifactCard
            card={CARD}
            surface={surface}
            selected={false}
            dragging={false}
            connectedPortIds={new Set(["artifact"])}
          />
        </SWRConfig>,
      );

    await React.act(async () => {
      renderCard(producerTableSurface("art-1"));
    });
    expect(plate().hasAttribute("data-artifact-arrive")).toBe(false);

    await React.act(async () => {
      renderCard(producerTableSurface("art-2"));
    });
    expect(plate().getAttribute("data-artifact-arrive")).toBe("true");
  });
});
