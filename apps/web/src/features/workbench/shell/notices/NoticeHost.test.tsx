import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Toast } from "@base-ui/react/toast";
import { describe, expect, it, vi } from "vitest";

const seen = vi.hoisted(() => ({
  props: {} as Record<string, Record<string, unknown>>,
}));

function double(name: string) {
  function Double(props: Record<string, unknown>) {
    seen.props[name] = props;
    return <div data-notice={name} />;
  }
  return Double;
}

vi.mock("../LinkedViewActivityToast", () => ({
  LinkedViewActivityToast: double("linked-view"),
}));
vi.mock("../GlobalIssueToastList", () => ({
  GlobalIssueToastList: double("global-issues"),
}));
vi.mock("../EngineConnectNotice", () => ({
  EngineConnectNotice: double("engine-connect"),
}));
vi.mock("../CanvasCleanupNotice", () => {
  const cleanup = double("cleanup");
  const remove = double("delete");
  // The Delete notice reuses the cleanup toast until 06c, named by its region.
  return {
    CanvasCleanupNotice: (props: Record<string, unknown>) =>
      props.regionLabel === "Delete" ? remove(props) : cleanup(props),
  };
});

import { NoticeHost, type NoticeHostProps } from "./NoticeHost";

function props(overrides: Partial<NoticeHostProps> = {}): NoticeHostProps {
  return {
    viewerActivity: null,
    toastManager: Toast.createToastManager(),
    globalIssues: [],
    onDismissGlobalIssue: vi.fn(),
    engineConnectLead: null,
    onUndoEngineConnect: vi.fn(),
    onDismissEngineConnect: vi.fn(),
    cleanupNotice: null,
    onUndoCleanup: vi.fn(),
    onDismissCleanup: vi.fn(),
    ...overrides,
  };
}

describe("NoticeHost", () => {
  it("mounts the five notices in their stacking order", () => {
    const html = renderToStaticMarkup(<NoticeHost {...props()} />);
    const order = [...html.matchAll(/data-notice="([^"]+)"/g)].map(
      ([, name]) => name,
    );
    expect(order).toEqual([
      "linked-view",
      "global-issues",
      "engine-connect",
      "cleanup",
      "delete",
    ]);
  });

  it("hands each notice its own state and handlers", () => {
    const retry = vi.fn();
    const hostProps = props({
      viewerActivity: { state: "error", message: "Lost", retry } as never,
      onDismissViewerActivity: vi.fn(),
      globalIssues: [{ id: "run", title: "Run", message: "Failed" }],
      engineConnectLead: "Connected Mistral",
      cleanupNotice: { key: "k", lead: "Tidied 3 cards" },
      deleteNotice: { key: "d", lead: "Deleted 2 cards." },
      onUndoDelete: vi.fn(),
      onDismissDelete: vi.fn(),
    });
    renderToStaticMarkup(<NoticeHost {...hostProps} />);
    expect(seen.props["linked-view"]).toMatchObject({
      activity: hostProps.viewerActivity,
      onRetry: retry,
      onDismiss: hostProps.onDismissViewerActivity,
    });
    expect(seen.props["global-issues"]).toMatchObject({
      issues: hostProps.globalIssues,
      onDismiss: hostProps.onDismissGlobalIssue,
    });
    expect(seen.props["engine-connect"]).toMatchObject({
      lead: "Connected Mistral",
      onUndo: hostProps.onUndoEngineConnect,
      onDismiss: hostProps.onDismissEngineConnect,
    });
    expect(seen.props.cleanup).toMatchObject({
      noticeKey: "k",
      lead: "Tidied 3 cards",
      onUndo: hostProps.onUndoCleanup,
      onDismiss: hostProps.onDismissCleanup,
    });
    expect(seen.props.delete).toMatchObject({
      noticeKey: "d",
      lead: "Deleted 2 cards.",
      onUndo: hostProps.onUndoDelete,
      onDismiss: hostProps.onDismissDelete,
    });
  });

  it("passes empty notices as null", () => {
    renderToStaticMarkup(<NoticeHost {...props()} />);
    expect(seen.props.cleanup).toMatchObject({ noticeKey: null, lead: null });
    expect(seen.props["linked-view"]).toMatchObject({
      activity: null,
      onRetry: undefined,
    });
  });
});
