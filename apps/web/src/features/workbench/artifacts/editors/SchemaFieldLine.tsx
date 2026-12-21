"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Ellipsis, MessageSquare, MessageSquareText } from "lucide-react";

import { IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TextInput } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Select } from "@/components/ui/select";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { useLeaving } from "./use-leaving";

const s = stylex.create({
  line: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.35fr) minmax(0, 1fr) 54px 26px 26px",
    columnGap: "6px",
    alignItems: "center",
    minHeight: "38px",
  },
  lineDense: {
    gridTemplateColumns: "minmax(0, 1.3fr) minmax(0, 1fr) 40px 20px 20px",
    columnGap: "3px",
    minHeight: "25px",
  },
  header: {
    minHeight: "22px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  headerDense: { minHeight: "16px", fontSize: "9px" },
  name: {
    alignSelf: "stretch",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
  },
  centered: { justifySelf: "center" },
  noteSet: { color: tokens.colorText },
});

/** The names of the columns a list of {@link SchemaFieldLine}s stands in. */
export function SchemaFieldLineHeader({
  dense,
  before,
  xstyle,
}: {
  dense: boolean;
  before?: React.ReactNode;
  xstyle?: stylex.StyleXStyles;
}) {
  return (
    <div
      {...stylex.props(
        s.line,
        dense && s.lineDense,
        s.header,
        dense && s.headerDense,
        xstyle,
      )}
      aria-hidden="true"
    >
      <div {...stylex.props(s.name)}>
        {before}
        Name
      </div>
      <span>Type</span>
      <span {...stylex.props(s.centered)}>Required</span>
    </div>
  );
}

/**
 * One field of an answer format on one line: its name, type, whether it is
 * required, its note and its actions. The Answer format editor and the Schema
 * Builder draw the same line.
 */
export function SchemaFieldLine<Type extends string>({
  label,
  name,
  type,
  typeOptions,
  required,
  note,
  noteOpen,
  error,
  index,
  last,
  dense,
  disabled,
  added,
  onLeaveAdded,
  before,
  after,
  xstyle,
  controlXstyle,
  onRename,
  onRenameCommit,
  onType,
  onRequired,
  onToggleNote,
  onMove,
  onRemove,
}: {
  /** What the controls call the field: its name, or its place while it has none. */
  label: string;
  name: string;
  type: Type;
  typeOptions: readonly { value: Type; label: string; disabled?: boolean }[];
  required: boolean;
  note: string;
  noteOpen: boolean;
  error?: string;
  index: number;
  last: boolean;
  dense: boolean;
  disabled: boolean;
  /** The field was just added: its name takes the focus. */
  added: boolean;
  /** The person went on from the name of a field just added. */
  onLeaveAdded: () => void;
  before?: React.ReactNode;
  after?: React.ReactNode;
  xstyle?: stylex.StyleXStyles;
  /** The name and the type, for a host with a tighter row. */
  controlXstyle?: stylex.StyleXStyles;
  onRename: (name: string) => void;
  /** Called when the person leaves the name box or presses Enter inside it. */
  onRenameCommit?: () => void;
  onType: (type: Type) => void;
  onRequired: (required: boolean) => void;
  onToggleNote: () => void;
  onMove: (direction: -1 | 1) => void;
  onRemove: () => void;
}) {
  const nameInput = React.useRef<HTMLInputElement>(null);
  useLeaving(nameInput, added, onLeaveAdded);
  const controlSize = dense ? "dense" : "md";
  const iconSize = dense ? 12 : 14;
  const buttonSize = dense ? "2xs" : "sm";
  return (
    <div {...stylex.props(s.line, dense && s.lineDense, xstyle)}>
      <div {...stylex.props(s.name)}>
        {before}
        <TextInput
          ref={nameInput}
          className="nodrag"
          size={controlSize}
          aria-label={`Name for field ${index + 1}`}
          aria-invalid={Boolean(error)}
          title={error}
          placeholder="Field name"
          autoFocus={added}
          value={name}
          disabled={disabled}
          xstyle={controlXstyle}
          onChange={(event) => onRename(event.target.value)}
          onBlur={() => onRenameCommit?.()}
          onKeyDown={(event) => {
            if (isComposingKeyEvent(event.nativeEvent)) return;
            if (event.key === "Enter") onRenameCommit?.();
          }}
        />
        {after}
      </div>
      <Select
        className="nodrag"
        size={controlSize}
        aria-label={`Type for ${label}`}
        value={type}
        disabled={disabled}
        xstyle={controlXstyle}
        options={typeOptions}
        onValueChange={(next) => {
          const option = typeOptions.find(({ value }) => value === next);
          if (option) onType(option.value);
        }}
      />
      <span {...stylex.props(s.centered)}>
        <Checkbox
          className="nodrag"
          size={dense ? "dense" : "sm"}
          aria-label={`Required for ${label}`}
          checked={required}
          disabled={disabled}
          onCheckedChange={onRequired}
        />
      </span>
      <IconButton
        className="nodrag"
        label={note ? `Note for ${label}` : `Add note to ${label}`}
        title={note || "Add a note"}
        size={buttonSize}
        variant="ghost"
        xstyle={note ? s.noteSet : undefined}
        aria-expanded={noteOpen}
        onClick={onToggleNote}
      >
        {note ? (
          <MessageSquareText size={iconSize} />
        ) : (
          <MessageSquare size={iconSize} />
        )}
      </IconButton>
      <Menu>
        <MenuTrigger
          disabled={disabled}
          render={
            <IconButton
              className="nodrag"
              label={`Actions for ${label}`}
              size={buttonSize}
              variant="ghost"
            />
          }
        >
          <Ellipsis size={iconSize} />
        </MenuTrigger>
        <MenuContent
          onKeyDown={(event) => {
            event.stopPropagation();
            event.nativeEvent.stopPropagation();
          }}
        >
          <MenuItem disabled={index === 0} onClick={() => onMove(-1)}>
            Move up
          </MenuItem>
          <MenuItem disabled={last} onClick={() => onMove(1)}>
            Move down
          </MenuItem>
          <MenuItem danger onClick={onRemove}>
            Delete field
          </MenuItem>
        </MenuContent>
      </Menu>
    </div>
  );
}
