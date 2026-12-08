// @vitest-environment jsdom

import * as React from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const mocks = vi.hoisted(() => ({
  sendFeedbackIssue: vi.fn(),
  onChanged: vi.fn(),
}));

vi.mock("@/lib/api/feedback", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/api/feedback")>();
  return { ...actual, sendFeedbackIssue: mocks.sendFeedbackIssue };
});

import { ApiError } from "@/lib/api/client";
import type { FeedbackReport } from "@/lib/api/contract";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import { agentIssueDraft } from "./github-issue";
import { SendIssueDialog } from "./SendIssueDialog";
import { CLOSED_SEND_ISSUE, sendIssueReducer } from "./send-issue-reducer";

const report = {
  id: "9b2e7c1a-1111-4222-8333-444455556666",
  created_at: "2026-11-27T10:00:00Z",
  kind: "bug",
  message: "The run button does nothing\nSecond line",
  page_path:
    "/workspaces/history-lab/projects/0f8fad5b-d9cb-469f-a165-70867728950e",
  status: "open",
  resolved_at: null,
  github_issue_url: null,
  reporter: { id: "u1", email: "person@example.test", display_name: "Person" },
  workspace: { id: "w1", slug: "history-lab", name: "History lab" },
  element: {
    tag: "button",
    selector: "main > button",
    label: "Run",
    role: "button",
    test_id: null,
    canvas_item_id: null,
    text: "Run",
    rect: { x: 0, y: 0, width: 10, height: 10 },
  },
  client: {
    viewport_width: 1280,
    viewport_height: 800,
    device_pixel_ratio: 2,
    user_agent: "Firefox",
    color_scheme: "light",
  },
  screenshot: { content_type: "image/png", byte_size: 10 },
} as unknown as FeedbackReport;

/** Mirrors how FeedbackInbox wires the row: reducer plus the send effect. */
function Harness({
  report: current,
  repository,
}: {
  report: FeedbackReport;
  repository: string;
}) {
  const [state, dispatch] = useEffectReducer(
    sendIssueReducer,
    CLOSED_SEND_ISSUE,
    (effect, dispatch) => {
      if (effect.type === "send") {
        void mocks.sendFeedbackIssue(current.id, effect.request).then(
          () => {
            void Promise.resolve(mocks.onChanged()).finally(() =>
              dispatch({ type: "sent" }),
            );
          },
          (error: unknown) =>
            dispatch({
              type: "failed",
              message:
                error instanceof ApiError && error.detail
                  ? error.detail
                  : "The report could not be sent. Try again.",
            }),
        );
      }
    },
  );
  return (
    <>
      <button
        type="button"
        onClick={() => {
          const draft = agentIssueDraft(current);
          dispatch({
            type: "open",
            title: draft.title,
            body: draft.body,
            includeScreenshot: Boolean(current.screenshot),
            operatorInstructions: "",
          });
        }}
      >
        Send to agent
      </button>
      <SendIssueDialog
        report={current}
        repository={repository}
        state={
          state.phase === "editing" || state.phase === "sending" ? state : null
        }
        onEdit={(draft) => dispatch({ type: "edit", draft })}
        onSubmit={() => dispatch({ type: "submit" })}
        onCancel={() => dispatch({ type: "cancel" })}
      />
    </>
  );
}

const mountedRoots = new Set<ReturnType<typeof createRoot>>();

async function renderHarness() {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  mountedRoots.add(root);
  await act(async () => {
    root.render(<Harness report={report} repository="acme/feedback" />);
  });
  return { container, root };
}

async function openDialog(container: HTMLElement) {
  const trigger = Array.from(container.querySelectorAll("button")).find(
    (button) => button.textContent === "Send to agent",
  );
  if (!trigger) throw new Error("expected the Send to agent button");
  await act(async () => {
    trigger.click();
    await Promise.resolve();
  });
  if (!document.querySelector('[role="dialog"]')) {
    throw new Error("expected the dialog to open");
  }
}

function setValue(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const prototype =
    element instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
    element,
    value,
  );
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

async function editAndSubmit(title: string, body: string) {
  const titleInput = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input[maxlength="256"]',
  );
  const textarea = document.querySelector<HTMLTextAreaElement>(
    '[role="dialog"] textarea',
  );
  if (!titleInput || !textarea) throw new Error("expected the issue fields");
  await act(async () => {
    setValue(titleInput, title);
    setValue(textarea, body);
  });
  const checkbox = document.querySelector<HTMLElement>('[role="checkbox"]');
  if (!checkbox) throw new Error("expected the screenshot checkbox");
  await act(async () => {
    checkbox.click();
    await Promise.resolve();
  });
  await act(async () => {
    document
      .querySelector('[role="dialog"] form')
      ?.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
    await Promise.resolve();
    await Promise.resolve();
  });
}

afterEach(async () => {
  await act(async () => {
    for (const root of mountedRoots) root.unmount();
  });
  mountedRoots.clear();
  document.body.replaceChildren();
});

beforeEach(() => {
  vi.clearAllMocks();
  mocks.onChanged.mockResolvedValue(undefined);
});

describe("SendIssueDialog", () => {
  it("previews the agent draft and sends the edited text without the screenshot", async () => {
    mocks.sendFeedbackIssue.mockResolvedValue(report);
    const { container } = await renderHarness();
    await openDialog(container);

    const draft = agentIssueDraft(report);
    const titleInput = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input[maxlength="256"]',
    );
    const textarea = document.querySelector<HTMLTextAreaElement>(
      '[role="dialog"] textarea',
    );
    expect(titleInput?.value).toBe(draft.title);
    expect(textarea?.value).toBe(draft.body);
    const checkbox = document.querySelector<HTMLElement>('[role="checkbox"]');
    expect(checkbox?.getAttribute("aria-checked")).toBe("true");

    await editAndSubmit("Edited title", "Edited body");

    expect(mocks.sendFeedbackIssue).toHaveBeenCalledTimes(1);
    expect(mocks.sendFeedbackIssue).toHaveBeenCalledWith(report.id, {
      title: "Edited title",
      body: "Edited body",
      include_screenshot: false,
      operator_instructions: "",
    });
    // Success refreshed the list and closed the dialog.
    expect(mocks.onChanged).toHaveBeenCalledTimes(1);
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("sends the operator instructions as their own field", async () => {
    mocks.sendFeedbackIssue.mockResolvedValue(report);
    const { container } = await renderHarness();
    await openDialog(container);

    const instructions = document.querySelector<HTMLTextAreaElement>(
      '[role="dialog"] textarea[maxlength="4000"]',
    );
    if (!instructions) {
      throw new Error("expected the operator instructions field");
    }
    expect(instructions.value).toBe("");
    await act(async () => {
      setValue(instructions, "Benchmark the run path before and after.");
    });
    await act(async () => {
      document
        .querySelector('[role="dialog"] form')
        ?.dispatchEvent(
          new Event("submit", { bubbles: true, cancelable: true }),
        );
      await Promise.resolve();
      await Promise.resolve();
    });

    const draft = agentIssueDraft(report);
    expect(mocks.sendFeedbackIssue).toHaveBeenCalledWith(report.id, {
      title: draft.title,
      body: draft.body,
      include_screenshot: true,
      operator_instructions: "Benchmark the run path before and after.",
    });
  });

  it("shows the server message and keeps the edited text when sending fails", async () => {
    mocks.sendFeedbackIssue.mockRejectedValue(
      new ApiError(409, "This report is already linked to an issue."),
    );
    const { container } = await renderHarness();
    await openDialog(container);

    await editAndSubmit("Kept title", "Kept body");

    expect(mocks.sendFeedbackIssue).toHaveBeenCalledTimes(1);
    expect(mocks.onChanged).not.toHaveBeenCalled();
    // The dialog is still open, with the server's message and the edits intact.
    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain(
      "This report is already linked to an issue.",
    );
    expect(
      document.querySelector<HTMLInputElement>(
        '[role="dialog"] input[maxlength="256"]',
      )?.value,
    ).toBe("Kept title");
    expect(
      document.querySelector<HTMLTextAreaElement>('[role="dialog"] textarea')
        ?.value,
    ).toBe("Kept body");
  });
});
