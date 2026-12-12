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
import { Field, TextInput } from "@/components/ui/field";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";

import { frameDialogStyles as s } from "./dialogs.styles";

/** The longest name a Project or Graph takes (the server's cap). */
export const NAME_MAX_LENGTH = 160;

export interface RenameDialogProps {
  readonly open: boolean;
  readonly title: string;
  readonly label: string;
  readonly initialName: string;
  /** Called with the trimmed name, only when it is non-empty and changed. */
  readonly onRename: (name: string) => void;
  readonly onOpenChange: (open: boolean) => void;
  /** The submit button's label; Rename by default. */
  readonly submitLabel?: string;
  /** The longest name accepted; {@link NAME_MAX_LENGTH} by default. */
  readonly maxLength?: number;
  /** Accept the initial name unchanged, as naming something new does. */
  readonly acceptUnchanged?: boolean;
}

/** One name field in a compact kit dialog; it replaces `window.prompt`. */
export function RenameDialog({
  open,
  title,
  label,
  initialName,
  onRename,
  onOpenChange,
  submitLabel = t("app.dialog.rename"),
  maxLength = NAME_MAX_LENGTH,
  acceptUnchanged = false,
}: RenameDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="compact">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {open ? (
            <RenameForm
              label={label}
              initialName={initialName}
              submitLabel={submitLabel}
              maxLength={maxLength}
              onCancel={() => onOpenChange(false)}
              onSubmit={(name) => {
                onOpenChange(false);
                const next = name.trim().slice(0, maxLength);
                if (next === "") return;
                if (acceptUnchanged || next !== initialName) onRename(next);
              }}
            />
          ) : null}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

function RenameForm({
  label,
  initialName,
  submitLabel,
  maxLength,
  onCancel,
  onSubmit,
}: {
  label: string;
  initialName: string;
  submitLabel: string;
  maxLength: number;
  onCancel: () => void;
  onSubmit: (name: string) => void;
}) {
  const [name, setName] = React.useState(initialName);
  return (
    <form
      {...stylex.props(s.form)}
      onSubmit={(event) => {
        event.preventDefault();
        onSubmit(name);
      }}
    >
      <Field label={label}>
        <TextInput
          autoFocus
          value={name}
          maxLength={maxLength}
          onFocus={(event) => event.currentTarget.select()}
          onChange={(event) => setName(event.currentTarget.value)}
        />
      </Field>
      <div {...stylex.props(s.actions)}>
        <Button
          type="button"
          variant="secondary"
          xstyle={phoneTouch.on}
          onClick={onCancel}
        >
          {t("app.dialog.cancel")}
        </Button>
        <Button
          type="submit"
          variant="primary"
          xstyle={phoneTouch.on}
          disabled={name.trim() === ""}
        >
          {submitLabel}
        </Button>
      </div>
    </form>
  );
}
