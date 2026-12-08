import { describe, expect, it } from "vitest";

import { runEffectSequence } from "@/lib/state/effect-reducer";

import {
  CLOSED_SEND_ISSUE,
  sendIssueReducer,
  type SendIssueAction,
  type SendIssueState,
} from "./send-issue-reducer";

const OPEN: SendIssueAction = {
  type: "open",
  title: "Bug: The run button does nothing",
  body: "Sent from Grafy's feedback inbox, report `r1`.",
  includeScreenshot: true,
  operatorInstructions: "",
};

const EDITING: SendIssueState = {
  phase: "editing",
  title: "Bug: The run button does nothing",
  body: "Sent from Grafy's feedback inbox, report `r1`.",
  includeScreenshot: true,
  operatorInstructions: "",
  error: null,
};

const SENDING: SendIssueState = {
  phase: "sending",
  title: "Bug: The run button does nothing",
  body: "Sent from Grafy's feedback inbox, report `r1`.",
  includeScreenshot: true,
  operatorInstructions: "",
};

function run(actions: readonly SendIssueAction[]) {
  return runEffectSequence(sendIssueReducer, CLOSED_SEND_ISSUE, actions);
}

describe("sendIssueReducer", () => {
  it("opens with the draft and no error", () => {
    const { state, effects } = run([OPEN]);
    expect(state).toEqual(EDITING);
    expect(effects).toEqual([]);
  });

  it("ignores open unless closed", () => {
    const { state, effects } = run([OPEN, OPEN]);
    expect(state).toEqual(EDITING);
    expect(effects).toEqual([]);
    const sending = run([OPEN, { type: "submit" }, OPEN]);
    expect(sending.state).toEqual(SENDING);
    expect(sending.effects).toHaveLength(1);
  });

  it("edits part of the draft and clears the error", () => {
    const { state } = run([
      OPEN,
      { type: "submit" },
      { type: "failed", message: "409 Conflict" },
      { type: "edit", draft: { title: "Bug: edited" } },
    ]);
    expect(state).toEqual({ ...EDITING, title: "Bug: edited" });
  });

  it("ignores edit unless editing", () => {
    expect(run([{ type: "edit", draft: { title: "x" } }]).state).toEqual(
      CLOSED_SEND_ISSUE,
    );
    const sending = run([
      OPEN,
      { type: "submit" },
      { type: "edit", draft: { title: "x" } },
    ]);
    expect(sending.state).toEqual(SENDING);
  });

  it("sends the exact previewed issue on submit", () => {
    const { state, effects } = run([
      OPEN,
      {
        type: "edit",
        draft: { includeScreenshot: false, body: "Edited body" },
      },
      { type: "submit" },
    ]);
    expect(state).toEqual({
      ...SENDING,
      includeScreenshot: false,
      body: "Edited body",
    });
    expect(effects).toEqual([
      {
        type: "send",
        request: {
          title: "Bug: The run button does nothing",
          body: "Edited body",
          include_screenshot: false,
          operator_instructions: "",
        },
      },
    ]);
  });

  it("sends the operator instructions beside the issue text", () => {
    const { state, effects } = run([
      OPEN,
      { type: "edit", draft: { operatorInstructions: "Run the tests first." } },
      { type: "submit" },
    ]);
    expect(state).toEqual({
      ...SENDING,
      operatorInstructions: "Run the tests first.",
    });
    expect(effects).toEqual([
      {
        type: "send",
        request: {
          title: "Bug: The run button does nothing",
          body: "Sent from Grafy's feedback inbox, report `r1`.",
          include_screenshot: true,
          operator_instructions: "Run the tests first.",
        },
      },
    ]);
  });

  it("refuses a blank title or body", () => {
    for (const draft of [
      { title: "   " },
      { body: " \n " },
      { title: "", body: "" },
    ]) {
      const { state, effects } = run([
        OPEN,
        { type: "edit", draft },
        { type: "submit" },
      ]);
      expect(state).toMatchObject({ phase: "editing" });
      expect(effects).toEqual([]);
    }
  });

  it("ignores a second submit while sending", () => {
    const { state, effects } = run([
      OPEN,
      { type: "submit" },
      { type: "submit" },
    ]);
    expect(state).toEqual(SENDING);
    expect(effects).toHaveLength(1);
  });

  it("ignores submit when closed", () => {
    const { state, effects } = run([{ type: "submit" }]);
    expect(state).toEqual(CLOSED_SEND_ISSUE);
    expect(effects).toEqual([]);
  });

  it("closes when sent", () => {
    const { state, effects } = run([
      OPEN,
      { type: "submit" },
      { type: "sent" },
    ]);
    expect(state).toEqual(CLOSED_SEND_ISSUE);
    expect(effects).toHaveLength(1);
  });

  it("ignores sent unless sending", () => {
    expect(run([{ type: "sent" }]).state).toEqual(CLOSED_SEND_ISSUE);
    expect(run([OPEN, { type: "sent" }]).state).toEqual(EDITING);
  });

  it("returns to editing with the server message when sending fails", () => {
    const { state, effects } = run([
      OPEN,
      { type: "edit", draft: { body: "Edited body" } },
      { type: "submit" },
      { type: "failed", message: "The report is already linked to an issue." },
    ]);
    expect(state).toEqual({
      ...EDITING,
      body: "Edited body",
      error: "The report is already linked to an issue.",
    });
    expect(effects).toHaveLength(1);
  });

  it("ignores failed unless sending", () => {
    expect(run([{ type: "failed", message: "x" }]).state).toEqual(
      CLOSED_SEND_ISSUE,
    );
    expect(run([OPEN, { type: "failed", message: "x" }]).state).toEqual(
      EDITING,
    );
  });

  it("closes on cancel while editing", () => {
    expect(run([OPEN, { type: "cancel" }]).state).toEqual(CLOSED_SEND_ISSUE);
  });

  it("ignores cancel while sending or closed", () => {
    const sending = run([OPEN, { type: "submit" }, { type: "cancel" }]);
    expect(sending.state).toEqual(SENDING);
    expect(run([{ type: "cancel" }]).state).toEqual(CLOSED_SEND_ISSUE);
  });
});
