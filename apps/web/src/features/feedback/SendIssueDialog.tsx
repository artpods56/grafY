"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, TextArea, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import type { FeedbackReport } from "@/lib/api/contract";
import { feedbackScreenshotUrl } from "@/lib/api/feedback";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { OpenSendIssueState, SendIssueDraft } from "./send-issue-reducer";

const s = stylex.create({
  form: { display: "grid", gap: tokens.space3 },
  shot: { margin: 0, display: "grid", gap: tokens.space2 },
  shotImage: {
    display: "block",
    width: "100%",
    maxHeight: "220px",
    objectFit: "contain",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurfaceSunken,
    transitionProperty: "opacity",
    transitionDuration: "120ms",
  },
  shotExcluded: { opacity: 0.35 },
  shotCaption: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
  },
  hint: { margin: 0, color: tokens.colorMuted, fontSize: tokens.fontSizeXs },
  actions: {
    display: "flex",
    justifyContent: "flex-end",
    gap: tokens.space2,
    paddingTop: tokens.space1,
  },
});

/**
 * Preview and send one report as an issue in the private feedback repository.
 * Open while editing or sending; `state` is null otherwise.
 */
export function SendIssueDialog({
  report,
  repository,
  state,
  onEdit,
  onSubmit,
  onCancel,
}: {
  report: FeedbackReport;
  /** "owner/name" of the private feedback repository. */
  repository: string;
  state: OpenSendIssueState | null;
  onEdit: (draft: Partial<SendIssueDraft>) => void;
  onSubmit: () => void;
  onCancel: () => void;
}) {
  // Keep the last content on screen while the dialog animates closed.
  const [shown, setShown] = React.useState(state);
  if (state !== null && state !== shown) setShown(state);
  const sending = state?.phase === "sending";

  return (
    <Dialog
      open={state !== null}
      onOpenChange={(open) => {
        if (!open && !sending) onCancel();
      }}
    >
      <DialogContent size="form" data-send-issue-ui="">
        <DialogHeader>
          <DialogTitle>Send to agent</DialogTitle>
          <DialogDescription>
            Files an issue in {repository} and labels it for an agent. Remove
            anything that should not be there.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          {shown ? (
            <form
              {...stylex.props(s.form)}
              onSubmit={(event) => {
                event.preventDefault();
                onSubmit();
              }}
            >
              <Field label="Title">
                <TextInput
                  autoFocus
                  maxLength={256}
                  value={shown.title}
                  onChange={(event) =>
                    onEdit({ title: event.currentTarget.value })
                  }
                  disabled={sending}
                />
              </Field>
              <Field label="Issue text">
                <TextArea
                  rows={14}
                  maxLength={20000}
                  value={shown.body}
                  onChange={(event) =>
                    onEdit({ body: event.currentTarget.value })
                  }
                  disabled={sending}
                />
              </Field>
              <Field label="Operator instructions">
                <TextArea
                  rows={4}
                  maxLength={4000}
                  value={shown.operatorInstructions}
                  onChange={(event) =>
                    onEdit({ operatorInstructions: event.currentTarget.value })
                  }
                  disabled={sending}
                />
              </Field>
              <p {...stylex.props(s.hint)}>
                Added below the issue text. The agent may follow what you write
                here; the report itself stays a description.
              </p>

              {report.screenshot ? (
                <figure {...stylex.props(s.shot)}>
                  <img /* eslint-disable-line @next/next/no-img-element -- authenticated screenshot */
                    src={feedbackScreenshotUrl(report.id)}
                    alt="Screenshot that will be sent"
                    {...stylex.props(
                      s.shotImage,
                      !shown.includeScreenshot && s.shotExcluded,
                    )}
                  />
                  <figcaption {...stylex.props(s.shotCaption)}>
                    <Checkbox
                      checked={shown.includeScreenshot}
                      onCheckedChange={(checked) =>
                        onEdit({ includeScreenshot: checked })
                      }
                      label="Include screenshot"
                      disabled={sending}
                    />
                    <span {...stylex.props(s.hint)}>
                      Added below the issue text.
                    </span>
                  </figcaption>
                </figure>
              ) : null}

              {shown.phase === "editing" && shown.error ? (
                <Notice tone="danger">{shown.error}</Notice>
              ) : null}
              <div {...stylex.props(s.actions)}>
                <Button
                  type="button"
                  variant="secondary"
                  size="md"
                  onClick={onCancel}
                  disabled={sending}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="md"
                  disabled={
                    sending ||
                    shown.title.trim() === "" ||
                    shown.body.trim() === ""
                  }
                >
                  {sending ? "Sending…" : "Send"}
                </Button>
              </div>
            </form>
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
