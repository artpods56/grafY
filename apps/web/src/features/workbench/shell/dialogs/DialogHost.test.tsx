import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PendingConnectionRoute } from "../../authoring/ConnectionRouteDialog";
import type { ConnectionRoute } from "../../authoring/connection-routes";

const seen = vi.hoisted(() => ({
  props: {} as Record<string, Record<string, unknown>>,
}));

function double(name: string) {
  function Double(props: Record<string, unknown>) {
    seen.props[name] = props;
    return <div data-dialog={name} />;
  }
  return Double;
}

vi.mock("../../config-ui/NodeSelector", () => ({
  NodeSelector: double("node-selector"),
}));
vi.mock("../../artifacts/editors/ArtifactEditorDialog", () => ({
  ArtifactEditorDialog: double("artifact-editor"),
}));
vi.mock("../../artifacts/selection-links/SelectionLinkDialog", () => ({
  SelectionLinkDialog: double("selection-link"),
}));
vi.mock("../../artifacts/NodeLivePreviewModal", () => ({
  NodeLivePreviewModal: double("live-preview"),
}));
vi.mock("../../artifacts/ArtifactFolderDropDialog", () => ({
  ArtifactFolderDropDialog: double("folder-drop"),
}));
vi.mock("../../authoring/ConnectionRouteDialog", () => ({
  ConnectionRouteDialog: double("connection-route"),
}));
vi.mock("../../authoring/connection-routes", () => ({
  connectionRouteSelection: (route: { id: string }) => ({
    projection: { path: ["pages", route.id] },
    conversionPath: [{ id: "convert", version: 2, extra: true }],
  }),
}));

import { DialogHost, type DialogHostProps } from "./DialogHost";

function props(overrides: Partial<DialogHostProps> = {}): DialogHostProps {
  return {
    workspaceId: "ws",
    projectId: "project",
    graphId: "graph",
    registry: {
      artifact_types: [{ id: "scalar.text" }],
      packs: [],
      nodes: [],
    } as unknown as DialogHostProps["registry"],
    canInsert: true,
    insertDisabledReason: undefined,
    onManagePacks: vi.fn(),
    libraryOpen: false,
    onLibraryOpenChange: vi.fn(),
    onAddCatalogNode: vi.fn(),
    artifactEditor: null,
    onArtifactEditorSaved: vi.fn(),
    onCloseArtifactEditor: vi.fn(),
    selectionLinks: {
      editor: { phase: "closed" },
      cards: [],
      fields: [],
      dispatch: vi.fn(),
    } as unknown as DialogHostProps["selectionLinks"],
    livePreviewTarget: null,
    onCloseLivePreview: vi.fn(),
    folderDrop: null,
    onPlaceFolderDropGroups: vi.fn(),
    onCloseFolderDrop: vi.fn(),
    pendingConnectionRoute: null,
    onUpdateEdge: vi.fn(),
    onAddWorkflowEdge: vi.fn(),
    onCloseConnectionRoute: vi.fn(),
    ...overrides,
  };
}

function handler(dialog: string, name: string) {
  return seen.props[dialog]![name] as (...args: unknown[]) => void;
}

beforeEach(() => {
  seen.props = {};
});

describe("DialogHost", () => {
  it("renders the six dialogs in their order", () => {
    const html = renderToStaticMarkup(<DialogHost {...props()} />);
    expect(
      [...html.matchAll(/data-dialog="([^"]+)"/g)].map(([, name]) => name),
    ).toEqual([
      "node-selector",
      "artifact-editor",
      "selection-link",
      "live-preview",
      "folder-drop",
      "connection-route",
    ]);
  });

  it("waits for the catalog before mounting the node selector", () => {
    const html = renderToStaticMarkup(
      <DialogHost {...props({ registry: null })} />,
    );
    expect(html).not.toContain("node-selector");
    expect(seen.props["artifact-editor"]).toMatchObject({ artifactTypes: [] });
  });

  it("wires the node selector to the catalog state", () => {
    const hostProps = props({ libraryOpen: true });
    renderToStaticMarkup(<DialogHost {...hostProps} />);
    expect(seen.props["node-selector"]).toMatchObject({
      open: true,
      activeGraphId: "graph",
      canInsert: true,
      onManagePacks: hostProps.onManagePacks,
      onOpenChange: hostProps.onLibraryOpenChange,
    });
    const spec = { id: "text-input" };
    handler("node-selector", "onAddNode")(spec);
    expect(hostProps.onAddCatalogNode).toHaveBeenCalledWith(spec);
  });

  it("closes the live preview only when it is asked to close", () => {
    const hostProps = props();
    renderToStaticMarkup(<DialogHost {...hostProps} />);
    expect(seen.props["live-preview"]).toMatchObject({ open: false });
    handler("live-preview", "onOpenChange")(true);
    expect(hostProps.onCloseLivePreview).not.toHaveBeenCalled();
    handler("live-preview", "onOpenChange")(false);
    expect(hostProps.onCloseLivePreview).toHaveBeenCalledTimes(1);
  });

  it("places all of a folder drop's groups, or one", () => {
    const groups = [{ id: "a" }, { id: "b" }];
    const hostProps = props({
      folderDrop: { groups } as unknown as DialogHostProps["folderDrop"],
    });
    renderToStaticMarkup(<DialogHost {...hostProps} />);
    handler("folder-drop", "onPlaceAll")();
    handler("folder-drop", "onPlaceGroup")(groups[1]);
    expect(hostProps.onPlaceFolderDropGroups).toHaveBeenNthCalledWith(
      1,
      groups,
    );
    expect(hostProps.onPlaceFolderDropGroups).toHaveBeenNthCalledWith(2, [
      groups[1],
    ]);
  });

  it("adds a new edge for the chosen route", () => {
    const pending = {
      connection: { source: "a", target: "b" },
      collectionMode: "each",
    } as unknown as PendingConnectionRoute;
    const hostProps = props({ pendingConnectionRoute: pending });
    renderToStaticMarkup(<DialogHost {...hostProps} />);
    const route = { id: "r" } as unknown as ConnectionRoute;
    handler("connection-route", "onSelect")(route);
    expect(hostProps.onAddWorkflowEdge).toHaveBeenCalledWith(
      pending.connection,
      "each",
      route,
    );
    expect(hostProps.onUpdateEdge).not.toHaveBeenCalled();
  });

  it("refines the existing edge when the route was asked for after connecting", () => {
    const pending = {
      connection: { source: "a", target: "b" },
      collectionMode: "each",
      refineEdgeId: "edge-1",
    } as unknown as PendingConnectionRoute;
    const hostProps = props({ pendingConnectionRoute: pending });
    renderToStaticMarkup(<DialogHost {...hostProps} />);
    handler("connection-route", "onSelect")({ id: "r" });
    expect(hostProps.onUpdateEdge).toHaveBeenCalledWith("edge-1", {
      route: {
        projection: { path: ["pages", "r"] },
        conversionPath: [{ id: "convert", version: 2 }],
      },
    });
    expect(hostProps.onAddWorkflowEdge).not.toHaveBeenCalled();
  });

  it("ignores a route chosen with nothing pending", () => {
    const hostProps = props();
    renderToStaticMarkup(<DialogHost {...hostProps} />);
    handler("connection-route", "onSelect")({ id: "r" });
    expect(hostProps.onAddWorkflowEdge).not.toHaveBeenCalled();
    expect(hostProps.onUpdateEdge).not.toHaveBeenCalled();
  });
});
