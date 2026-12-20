"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";

import { frameDialogStyles as s } from "./dialogs.styles";

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly message: string;
  /**
   * The confirming action's label. Without one the dialog only informs: its
   * single button closes it (a refused delete).
   */
  readonly confirmLabel?: string;
  /** The label of the button that backs out. Defaults to Cancel (or Close). */
  readonly cancelLabel?: string;
  /** The confirming action destroys something: red. */
  readonly danger?: boolean;
  readonly onConfirm?: () => void;
  readonly onOpenChange: (open: boolean) => void;
}

/** A yes/no question in a compact kit dialog; it replaces `window.confirm`. */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel,
  cancelLabel,
  danger = false,
  onConfirm,
  onOpenChange,
}: ConfirmDialogProps) {
  const informOnly = confirmLabel === undefined;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(s.form)}>
            <p {...stylex.props(s.message)}>{message}</p>
            <div {...stylex.props(s.actions)}>
              <Button
                type="button"
                variant="secondary"
                xstyle={phoneTouch.on}
                autoFocus={informOnly || danger}
                onClick={() => onOpenChange(false)}
              >
                {cancelLabel ??
                  (informOnly ? t("app.dialog.close") : t("app.dialog.cancel"))}
              </Button>
              {informOnly ? null : (
                <Button
                  type="button"
                  variant={danger ? "danger" : "primary"}
                  xstyle={phoneTouch.on}
                  autoFocus={!danger}
                  onClick={() => {
                    // Closing can synchronously discard the pending request.
                    onConfirm?.();
                    onOpenChange(false);
                  }}
                >
                  {confirmLabel}
                </Button>
              )}
            </div>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
