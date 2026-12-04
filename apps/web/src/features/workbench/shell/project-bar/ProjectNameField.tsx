"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { TextInput } from "@/components/ui/field";
import { t } from "@/lib/i18n";

import { NAME_MAX_LENGTH } from "../dialogs/RenameDialog";

import { projectBarStyles as s } from "./project-bar.styles";

export interface ProjectNameFieldProps {
  readonly name: string;
  /** This person may rename the Project (or the draft on `/new`). */
  readonly canRename: boolean;
  /** Called with the trimmed name, only when it is non-empty and changed. */
  readonly onRename: (name: string) => void;
}

/**
 * The Project name in the bar. A click renames it in place: Enter (or leaving
 * the field) commits, Esc cancels (§4 F1).
 */
export function ProjectNameField({
  name,
  canRename,
  onRename,
}: ProjectNameFieldProps) {
  const [draft, setDraft] = React.useState<string | null>(null);
  const buttonRef = React.useRef<HTMLButtonElement | null>(null);
  const settledRef = React.useRef(false);

  const finish = (commit: boolean) => {
    if (draft === null || settledRef.current) return;
    settledRef.current = true;
    const next = draft.trim().slice(0, NAME_MAX_LENGTH);
    setDraft(null);
    if (commit && next !== "" && next !== name) onRename(next);
    // Back to the button, so the keyboard stays in the bar.
    window.requestAnimationFrame(() => buttonRef.current?.focus());
  };

  if (draft !== null) {
    return (
      <TextInput
        autoFocus
        aria-label={t("project.name.label")}
        value={draft}
        maxLength={NAME_MAX_LENGTH}
        xstyle={s.nameField}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => finish(true)}
        onKeyDown={(event) => {
          // The canvas listens on window; a name key never reaches it.
          event.stopPropagation();
          if (event.key === "Enter") {
            event.preventDefault();
            finish(true);
          } else if (event.key === "Escape") {
            event.preventDefault();
            finish(false);
          }
        }}
      />
    );
  }

  return (
    <button
      ref={buttonRef}
      type="button"
      disabled={!canRename}
      title={name}
      {...stylex.props(s.trigger, s.touch)}
      onClick={() => {
        settledRef.current = false;
        setDraft(name);
      }}
    >
      <span {...stylex.props(s.name)}>{name}</span>
    </button>
  );
}
