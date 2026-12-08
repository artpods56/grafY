import type { FeedbackIssueRequest } from "@/lib/api/contract";

/**
 * Sending one report to the private feedback repository. The operator previews
 * and edits the exact issue text, so the draft lives here until it is sent.
 */
/** The editable part of the issue an operator previews before sending. */
export interface SendIssueDraft {
  readonly title: string;
  readonly body: string;
  readonly includeScreenshot: boolean;
  /** Sent separately; the server appends it below the issue text. */
  readonly operatorInstructions: string;
}

export type SendIssueState =
  | { readonly phase: "closed" }
  | (SendIssueDraft & {
      readonly phase: "editing";
      readonly error: string | null;
    })
  | (SendIssueDraft & { readonly phase: "sending" });

export type SendIssueAction =
  | ({ readonly type: "open" } & SendIssueDraft)
  | { readonly type: "edit"; readonly draft: Partial<SendIssueDraft> }
  | { readonly type: "submit" }
  | { readonly type: "sent" }
  | { readonly type: "failed"; readonly message: string }
  | { readonly type: "cancel" };

export type SendIssueEffect = {
  readonly type: "send";
  readonly request: FeedbackIssueRequest;
};

export const CLOSED_SEND_ISSUE: SendIssueState = { phase: "closed" };

/** Open while editing or sending; `state` is null (closed) otherwise. */
export type OpenSendIssueState = Extract<
  SendIssueState,
  { phase: "editing" | "sending" }
>;

export function sendIssueReducer(
  state: SendIssueState,
  action: SendIssueAction,
  exec: (effect: SendIssueEffect) => void,
): SendIssueState {
  switch (action.type) {
    case "open":
      if (state.phase !== "closed") return state;
      return {
        phase: "editing",
        title: action.title,
        body: action.body,
        includeScreenshot: action.includeScreenshot,
        operatorInstructions: action.operatorInstructions,
        error: null,
      };
    case "edit":
      if (state.phase !== "editing") return state;
      return { ...state, ...action.draft, error: null };
    case "submit": {
      if (state.phase !== "editing") return state;
      if (state.title.trim() === "" || state.body.trim() === "") return state;
      exec({
        type: "send",
        request: {
          title: state.title,
          body: state.body,
          include_screenshot: state.includeScreenshot,
          operator_instructions: state.operatorInstructions,
        },
      });
      return {
        phase: "sending",
        title: state.title,
        body: state.body,
        includeScreenshot: state.includeScreenshot,
        operatorInstructions: state.operatorInstructions,
      };
    }
    case "sent":
      if (state.phase !== "sending") return state;
      return CLOSED_SEND_ISSUE;
    case "failed":
      if (state.phase !== "sending") return state;
      return {
        phase: "editing",
        title: state.title,
        body: state.body,
        includeScreenshot: state.includeScreenshot,
        operatorInstructions: state.operatorInstructions,
        error: action.message,
      };
    case "cancel":
      if (state.phase !== "editing") return state;
      return CLOSED_SEND_ISSUE;
  }
}
