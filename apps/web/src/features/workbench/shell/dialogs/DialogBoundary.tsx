"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { ErrorBoundary } from "@/components/error-boundary";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { t } from "@/lib/i18n";

import { frameDialogStyles as s } from "./dialogs.styles";

/**
 * Keeps one dialog's render failure from taking the Workbench with it. While
 * the dialog is open its place is taken by a small kit dialog that says so and
 * closes through the dialog's own `onClose`; a dialog that fails while closed
 * draws nothing, since there is nothing to apologise for.
 */
export function DialogBoundary({
  name,
  open,
  onClose,
  children,
}: {
  /** Names the dialog in the report: "node selector". */
  readonly name: string;
  readonly open: boolean;
  /** Closes the dialog in the state that owns it. */
  readonly onClose: () => void;
  readonly children: React.ReactNode;
}) {
  return (
    <ErrorBoundary
      boundary={name}
      resetKeys={[open]}
      fallback={({ reset }) =>
        open ? (
          <Dialog
            open
            onOpenChange={(next) => {
              if (next) return;
              onClose();
              reset();
            }}
          >
            <DialogContent size="compact">
              <DialogHeader>
                <DialogTitle>{t("app.error.dialog.title")}</DialogTitle>
              </DialogHeader>
              <DialogBody>
                <div {...stylex.props(s.form)}>
                  <p {...stylex.props(s.message)}>
                    {t("app.error.dialog.body")}
                  </p>
                  <div {...stylex.props(s.actions)}>
                    <Button
                      type="button"
                      variant="secondary"
                      autoFocus
                      onClick={() => {
                        onClose();
                        reset();
                      }}
                    >
                      {t("app.dialog.close")}
                    </Button>
                  </div>
                </div>
              </DialogBody>
            </DialogContent>
          </Dialog>
        ) : null
      }
    >
      {children}
    </ErrorBoundary>
  );
}
