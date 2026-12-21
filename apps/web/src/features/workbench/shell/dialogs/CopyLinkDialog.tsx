"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, TextInput } from "@/components/ui/field";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";

import { frameDialogStyles as s } from "./dialogs.styles";

export interface CopyLinkDialogProps {
  /** The link to hand over; null keeps the dialog closed. */
  readonly href: string | null;
  readonly workspaceName: string;
  readonly onClose: () => void;
}

/**
 * The link to this view in a read-only field, for an origin without the async
 * clipboard (a plain-HTTP LAN address) or a refused write. It replaces the
 * `window.prompt` fallback of `useSharedViewLink`.
 */
export function CopyLinkDialog({
  href,
  workspaceName,
  onClose,
}: CopyLinkDialogProps) {
  const [result, setResult] = React.useState<{
    href: string | null;
    copied: boolean;
  } | null>(null);
  if (result && result.href !== href) setResult(null);
  const inputRef = React.useRef<HTMLInputElement | null>(null);
  return (
    <Dialog
      open={href !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle>{t("project.link.title")}</DialogTitle>
          <DialogDescription>
            {t("project.link.manual", { workspace: workspaceName })}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(s.form)}>
            <Field label={t("project.link.field")}>
              <div {...stylex.props(s.linkRow)}>
                <TextInput
                  ref={inputRef}
                  readOnly
                  autoFocus
                  value={href ?? ""}
                  xstyle={s.linkInput}
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button
                  type="button"
                  variant="secondary"
                  xstyle={phoneTouch.on}
                  onClick={() => {
                    const input = inputRef.current;
                    if (!input) return;
                    input.focus();
                    input.select();
                    // The legacy copy works where the async clipboard does not.
                    try {
                      setResult({
                        href,
                        copied: document.execCommand?.("copy") === true,
                      });
                    } catch {
                      setResult({ href, copied: false });
                    }
                  }}
                >
                  {t("app.dialog.copy")}
                </Button>
              </div>
            </Field>
            <span role="status">
              {result
                ? t(
                    result.copied
                      ? "app.dialog.copied"
                      : "app.dialog.copyFailed",
                  )
                : null}
            </span>
            <div {...stylex.props(s.actions)}>
              <Button
                type="button"
                variant="primary"
                xstyle={phoneTouch.on}
                onClick={onClose}
              >
                {t("app.dialog.close")}
              </Button>
            </div>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
