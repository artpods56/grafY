// @vitest-environment jsdom
import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { SWRConfig } from "swr";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { TextHead } from "../../artifacts/artifact-renderers/text-head";
import type { ArtifactCardSurfaceData } from "../cell-contracts";
import type { CellCardModel } from "../cell-model";
import { CellArtifactCard } from "./CellArtifactCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

// Each artifact's text arrives when the test says so.
const pendingText = new Map<string, (head: TextHead) => void>();
vi.mock("../../artifacts/artifact-renderers/card-text", async (original) => ({
  ...(await original<
    typeof import("../../artifacts/artifact-renderers/card-text")
  >()),
  fetchCardText: ([, , artifactId]: readonly [string, string, string]) =>
    new Promise<TextHead>((resolve) => pendingText.set(artifactId, resolve)),
}));

const CARD: CellCardModel = {
  id: "viewer-1",
  kind: "artifact",
  title: "Text",
  subtitle: "From output",
  col: 0,
  row: 0,
  widthCells: 11,
  heightCells: 6,
  ports: [],
  resizable: true,
};

function followingText(artifactId: string): ArtifactCardSurfaceData {
  return {
    kind: "artifact",
    previewKind: "text",
    artifactTypeId: "scalar.text",
    typeLabel: "Text",
    producerLinked: true,
    workspaceId: "ws",
    artifact: {
      artifact_id: artifactId,
      artifact_type: "scalar.text",
      schema_version: 1,
    },
  };
}

const plate = () =>
  document.querySelector<HTMLElement>("[data-artifact-preview]");
const outgoing = () =>
  document.querySelector<HTMLElement>("[data-artifact-outgoing]");

describe("CellArtifactCard replacing a producer's artifact", () => {
  let host: HTMLDivElement;
  let root: Root;
  const cache = new Map();

  const show = (surface: ArtifactCardSurfaceData) =>
    React.act(async () => {
      root.render(
        <SWRConfig value={{ provider: () => cache }}>
          <CellArtifactCard
            card={CARD}
            surface={surface}
            selected={false}
            dragging={false}
            connectedPortIds={new Set()}
          />
        </SWRConfig>,
      );
    });
  const arrive = (artifactId: string, text: string) =>
    React.act(async () => {
      pendingText.get(artifactId)?.({ text, truncated: false });
    });

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // jsdom ships no matchMedia: motion is allowed.
    window.matchMedia = vi.fn().mockReturnValue({
      matches: false,
    }) as unknown as typeof window.matchMedia;
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await React.act(async () => root.unmount());
    host.remove();
    cache.clear();
    pendingText.clear();
    vi.useRealTimers();
  });

  it("keeps the old text on the plate, shining, until the new text has loaded, then wipes it in", async () => {
    await show(followingText("art-1"));
    await arrive("art-1", "first answer");
    expect(plate()?.textContent).toContain("first answer");

    await show(followingText("art-2"));
    expect(plate()?.textContent).toContain("first answer");
    expect(document.querySelector("[data-plate-shine]")).not.toBeNull();
    expect(plate()?.hasAttribute("data-artifact-reveal")).toBe(false);

    await arrive("art-2", "second answer");
    expect(plate()?.textContent).toContain("second answer");
    expect(plate()?.getAttribute("data-artifact-reveal")).toBe("true");
    expect(outgoing()?.textContent).toContain("first answer");
    expect(document.querySelector("[data-plate-reveal-band]")).not.toBeNull();

    await React.act(async () => {
      vi.runOnlyPendingTimers();
    });
    expect(outgoing()).toBeNull();
    expect(plate()?.hasAttribute("data-artifact-reveal")).toBe(false);
    expect(plate()?.textContent).toContain("second answer");
  });
});
