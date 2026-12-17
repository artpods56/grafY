"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Select as BaseSelect } from "@base-ui/react/select";
import { Check, ChevronDown } from "lucide-react";

import { isFeedbackFrozen } from "@/features/feedback/use-feedback-freeze";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";

/**
 * `dense` is the canvas-card step: a layer inspector's row is 25px and its type
 * is 9px, and the desktop steps put fewer controls per screenful inside the
 * card's own scroll area.
 */
export type SelectSize = "dense" | "sm" | "md";

/** One choice in the closed list a select draws. */
export interface SelectOption {
  readonly value: string;
  readonly label: React.ReactNode;
  readonly disabled?: boolean;
}

export type SelectProps = {
  /** The choice in force; `null` means nothing chosen yet. */
  value: string | null;
  /** The closed list of choices, drawn in order. */
  options: ReadonlyArray<SelectOption>;
  onValueChange: (value: string) => void;
  /** Drawn in the trigger while the value matches no option. */
  placeholder?: React.ReactNode;
  /** Marks the control failed. `Field` passes its error through as `aria-invalid`. */
  invalid?: boolean;
  /** Monospace text, for schema paths, type names and column ids. */
  mono?: boolean;
  /** Fill the row (`true`, the form case) or take the width of the longest option. */
  block?: boolean;
  size?: SelectSize;
  disabled?: boolean;
  readOnly?: boolean;
  name?: string;
  id?: string;
  /** Plain class names added after the StyleX ones, e.g. React Flow's "nodrag nopan". */
  className?: string;
  /** Caller overrides made with stylex.create, applied last so they win. */
  xstyle?: stylex.StyleXStyles;
  "aria-invalid"?: boolean | "true" | "false";
} & Pick<
  React.ComponentPropsWithoutRef<typeof BaseSelect.Trigger>,
  | "aria-label"
  | "aria-labelledby"
  | "aria-describedby"
  | "aria-keyshortcuts"
  | "title"
  /** A canvas card keeps its type controls out of the tab order and points the
   * card at the column being edited on focus, as its text inputs do. */
  | "onFocus"
  | "tabIndex"
>;

const select = stylex.create({
  trigger: {
    appearance: "none",
    boxSizing: "border-box",
    minWidth: 0,
    margin: 0,
    paddingInline: "8px",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorBorder,
      ":hover:not(:disabled)": tokens.colorBorderStrong,
    },
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurfaceRaised,
    color: {
      default: tokens.colorText,
      ":disabled": tokens.colorTextDisabled,
    },
    fontFamily: "inherit",
    textAlign: "left",
    cursor: { default: "pointer", ":disabled": "not-allowed" },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  /** The popup is the app's, so an open option list is a page surface the
   * feedback picker can freeze, mark and screenshot. */
  value: {
    flex: 1,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  icon: {
    flexShrink: 0,
    display: "inline-flex",
    color: tokens.colorMuted,
  },
  block: {
    width: "100%",
  },
  inline: {
    width: "auto",
    maxWidth: "100%",
  },
  dense: {
    height: "25px",
    fontSize: "9px",
    paddingInline: "6px",
    gap: "4px",
    borderRadius: tokens.radiusSm,
  },
  sm: {
    height: "28px",
    fontSize: tokens.fontSizeXs,
  },
  md: {
    height: "32px",
    fontSize: tokens.fontSizeSm,
  },
  mono: {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },
  invalid: {
    borderColor: tokens.colorDanger,
  },
  positioner: {
    zIndex: layers.popups,
    outline: "none",
  },
  panel: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: "1px",
    minWidth: "140px",
    maxWidth: "min(320px, calc(100vw - 16px))",
    maxHeight: "min(420px, var(--available-height))",
    overflowY: "auto",
    padding: "4px",
    outline: "none",
    transformOrigin: "var(--transform-origin)",
    transitionProperty: "opacity, transform",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    opacity: {
      default: 1,
      ":is([data-starting-style], [data-ending-style])": 0,
    },
    transform: {
      default: "none",
      ":is([data-starting-style], [data-ending-style])": "scale(0.97)",
    },
  },
  item: {
    minHeight: { default: "28px", "@media (pointer: coarse)": "40px" },
    display: "flex",
    alignItems: "center",
    gap: "8px",
    padding: "0 8px",
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
      "[data-highlighted]": tokens.colorHover,
    },
    color: {
      default: tokens.colorText,
      "[data-selected]": tokens.colorAccent,
      "[data-disabled]": tokens.colorTextDisabled,
    },
    cursor: { default: "pointer", "[data-disabled]": "not-allowed" },
    outline: "none",
  },
  /** Holds its room on every row, so a check never moves a label. */
  check: { display: "inline-flex", flexShrink: 0, width: "13px" },
  itemMono: {
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  },
});

function joinClassNames(...names: Array<string | undefined>) {
  return names.filter(Boolean).join(" ") || undefined;
}

type SelectFrameProps = Omit<
  SelectProps,
  "value" | "options" | "onValueChange" | "name" | "readOnly"
>;

/** Keeps the list open while the feedback picker holds the page. */
function useSelectOpen() {
  const [open, setOpen] = React.useState(false);
  return {
    open,
    onOpenChange: (next: boolean) => {
      // The feedback picker holds the page while its owner picks a target,
      // and an open option list is a target like any other: its focus grab
      // must not close the list before the row is marked.
      if (!next && isFeedbackFrozen()) return;
      setOpen(next);
    },
  };
}

/** The trigger and the popup both selects draw; `children` are the options. */
const SelectFrame = React.forwardRef<
  HTMLButtonElement,
  SelectFrameProps & { children: React.ReactNode }
>(function SelectFrame(
  {
    placeholder,
    invalid,
    mono = false,
    block = true,
    size = "md",
    disabled,
    id,
    className,
    xstyle,
    children,
    "aria-invalid": ariaInvalid,
    ...trigger
  },
  ref,
) {
  const invalidSet =
    invalid === true || ariaInvalid === true || ariaInvalid === "true";
  const triggerStyled = stylex.props(
    select.trigger,
    select[size],
    block ? select.block : select.inline,
    mono ? select.mono : null,
    invalidSet ? select.invalid : null,
    xstyle,
  );
  const panelStyled = stylex.props(overlay.popup, select.panel);
  return (
    <>
      <BaseSelect.Trigger
        ref={ref}
        id={id}
        disabled={disabled}
        className={joinClassNames(triggerStyled.className, className)}
        style={triggerStyled.style}
        {...trigger}
      >
        <BaseSelect.Value
          placeholder={placeholder}
          {...stylex.props(select.value)}
        />
        <BaseSelect.Icon {...stylex.props(select.icon)}>
          <ChevronDown size={11} aria-hidden="true" />
        </BaseSelect.Icon>
      </BaseSelect.Trigger>
      <BaseSelect.Portal>
        <BaseSelect.Positioner
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={8}
          {...stylex.props(select.positioner)}
        >
          <BaseSelect.Popup
            // A list over the canvas must not start a drag, a pan or a zoom,
            // nor leak Delete/Backspace to canvas card deletion.
            className={joinClassNames(
              "nodrag nopan nowheel",
              panelStyled.className,
            )}
            style={panelStyled.style}
            onKeyDown={(event) => {
              if (
                event.key === "Delete" ||
                event.key === "Backspace" ||
                ((event.key === "f" || event.key === "F") &&
                  !event.metaKey &&
                  !event.ctrlKey &&
                  !event.altKey)
              ) {
                event.stopPropagation();
                event.nativeEvent.stopPropagation();
              }
            }}
          >
            {children}
          </BaseSelect.Popup>
        </BaseSelect.Positioner>
      </BaseSelect.Portal>
    </>
  );
});

/**
 * A choose-one-from-a-list control that matches `Field`'s other controls.
 *
 * The option list is drawn by the app, in a portal at the popup layer — not the
 * platform's dropdown — so an open list stays inside the DOM: the feedback
 * picker can hold it, mark one of its rows, and screenshot it, and the list
 * follows the app's theme and type scale at any zoom. That trade was accepted
 * deliberately: every site is a short closed list, the Base UI positioner
 * handles the viewport collisions a canvas card needs, and the picker refuses
 * to close the list while it holds the page. Mobile keeps the platform's
 * ergonomics only in spirit; verify coarse-pointer use against a native wheel
 * picker before trusting it in production.
 *
 * Renders as `Field`'s control, so `<Field label="Rows per page"><Select …>` gets
 * the label wiring, the description, and the error message for free; standalone
 * it names itself through its `aria-label` prop.
 */
export const Select = React.forwardRef<HTMLButtonElement, SelectProps>(
  function Select(
    { value, options, onValueChange, readOnly, name, ...frame },
    ref,
  ) {
    const openState = useSelectOpen();
    return (
      <BaseSelect.Root
        value={value}
        items={options}
        name={name}
        disabled={frame.disabled}
        readOnly={readOnly}
        {...openState}
        onValueChange={(next) => onValueChange(next as string)}
      >
        <SelectFrame ref={ref} {...frame}>
          {options.map((option) => (
            <BaseSelect.Item
              key={option.value}
              value={option.value}
              disabled={option.disabled}
              {...stylex.props(
                select.item,
                frame.mono ? select.itemMono : null,
              )}
            >
              {option.label}
            </BaseSelect.Item>
          ))}
        </SelectFrame>
      </BaseSelect.Root>
    );
  },
);

/**
 * A choose-any-from-a-list control: the same trigger and list as {@link Select},
 * which stays open while options are checked. The trigger names the chosen ones.
 */
export const MultiSelect = React.forwardRef<
  HTMLButtonElement,
  SelectFrameProps & {
    value: readonly string[];
    options: ReadonlyArray<SelectOption>;
    onValueChange: (value: string[]) => void;
  }
>(function MultiSelect({ value, options, onValueChange, ...frame }, ref) {
  const openState = useSelectOpen();
  return (
    <BaseSelect.Root
      multiple
      value={[...value]}
      items={options}
      disabled={frame.disabled}
      {...openState}
      onValueChange={(next) => onValueChange(next)}
    >
      <SelectFrame ref={ref} {...frame}>
        {options.map((option) => (
          <BaseSelect.Item
            key={option.value}
            value={option.value}
            disabled={option.disabled}
            {...stylex.props(select.item, frame.mono ? select.itemMono : null)}
          >
            <span aria-hidden="true" {...stylex.props(select.check)}>
              <BaseSelect.ItemIndicator>
                <Check size={13} />
              </BaseSelect.ItemIndicator>
            </span>
            {option.label}
          </BaseSelect.Item>
        ))}
      </SelectFrame>
    </BaseSelect.Root>
  );
});
