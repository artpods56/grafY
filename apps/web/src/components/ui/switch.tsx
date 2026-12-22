"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Switch as BaseSwitch } from "@base-ui/react/switch";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { phoneTouch } from "./touch-target";

function joinClassNames(...names: Array<string | undefined>) {
  return names.filter(Boolean).join(" ") || undefined;
}

/**
 * `dense` is the canvas-card step. A layer inspector holds its controls in a 25px
 * row with a 9px label, and the desktop steps put fewer controls per screenful
 * inside the card's own scroll area.
 */
export type SwitchSize = "dense" | "sm" | "md";

export type SwitchProps = {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  /**
   * The visible name, set after the track. Clicking it toggles the switch, so a
   * row that is only "label + switch" needs no other markup.
   */
  label?: React.ReactNode;
  disabled?: boolean;
  size?: SwitchSize;
  /** Identifies the control when a form submits it. */
  name?: string;
  /** Names the control when `label` is an icon or lives elsewhere. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  /**
   * A native tooltip, for the case where the row's own text is truncated and the
   * tooltip is what expands it.
   */
  title?: string;
  /**
   * Pointer intent on the control itself — on a canvas, this is where a call site
   * stops the event so the card does not start dragging.
   */
  onClick?: React.MouseEventHandler<HTMLElement>;
  /**
   * For a switch in a page rather than a canvas card: on the shell's phone
   * breakpoint the row grows to 44px and the track to the pill a thumb aims at.
   * Say it here instead of copying the media query, and never on a control inside
   * a card, which keeps its pixel size at every viewport.
   */
  phoneTouch?: boolean;
  /**
   * Plain class names added after the StyleX ones. On a canvas card this is how
   * the row keeps React Flow's `nodrag nopan`: React Flow walks up from the
   * event target, so the root carries them.
   */
  className?: string;
  /** Caller overrides made with stylex.create, applied last so they win. */
  xstyle?: stylex.StyleXStyles;
};

const toggle = stylex.create({
  root: {
    display: "inline-flex",
    alignItems: "center",
    gap: "7px",
    minWidth: 0,
    margin: 0,
    cursor: "pointer",
    color: tokens.colorText,
    userSelect: "none",
  },
  /** The canvas rows that take the dense control are 9px type. */
  dense: {
    gap: "5px",
    fontSize: "9px",
    lineHeight: 1.3,
  },
  sm: {
    gap: "6px",
    fontSize: tokens.fontSizeXs,
    lineHeight: 1.35,
  },
  md: {
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.4,
  },
  disabled: {
    cursor: "not-allowed",
    color: tokens.colorTextDisabled,
  },
  label: {
    minWidth: 0,
    overflowWrap: "anywhere",
  },
  track: {
    position: "relative",
    flexShrink: 0,
    boxSizing: "border-box",
    borderWidth: 1,
    borderStyle: "solid",
    borderRadius: "9999px",
    transitionProperty: "background-color, border-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  /** The kit's focus ring, the same outline `IconButton` draws. */
  focusRing: {
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "1px",
  },
  denseTrack: {
    width: "22px",
    height: "13px",
  },
  smTrack: {
    width: "26px",
    height: "15px",
  },
  mdTrack: {
    width: "31px",
    height: "18px",
  },
  off: {
    backgroundColor: tokens.colorSurfaceRaised,
    borderColor: tokens.colorBorder,
  },
  on: {
    backgroundColor: `color-mix(in srgb, ${tokens.colorAccent} 74%, ${tokens.colorSurface})`,
    borderColor: `color-mix(in srgb, ${tokens.colorAccent} 74%, ${tokens.colorSurface})`,
  },
  trackDisabled: {
    backgroundColor: tokens.colorSurfaceMuted,
    borderColor: tokens.colorDivider,
  },
  /**
   * Centred with `top` / `bottom` and auto margins rather than `top: 50%` and a
   * negative `marginTop`: the thumb's travel is a `transform`, so the two never
   * fight, and the same rule centres the 20px phone thumb in the taller phone
   * pill without a per-size offset.
   */
  thumb: {
    position: "absolute",
    top: 0,
    bottom: 0,
    insetInlineStart: "2px",
    marginTop: "auto",
    marginBottom: "auto",
    display: "block",
    boxSizing: "border-box",
    borderRadius: "9999px",
    backgroundColor: tokens.colorSwitchThumb,
    boxShadow: tokens.shadowNode,
    transitionProperty: "transform, background-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  thumbOn: {
    backgroundColor: tokens.colorOnAccent,
  },
  denseThumb: {
    width: "9px",
    height: "9px",
  },
  smThumb: {
    width: "11px",
    height: "11px",
  },
  mdThumb: {
    width: "14px",
    height: "14px",
  },
  thumbDisabled: {
    backgroundColor: tokens.colorTextDisabled,
    boxShadow: "none",
  },
  /**
   * The phone step, shared by every desktop size: the track becomes the 44x26 pill
   * a thumb aims at and the thumb the 20px mark inside it. They set `min` sizes, so
   * they compose with the desktop `width` / `height` rather than replacing them —
   * see the one-property rule in `touch-target.ts`.
   */
  phoneTrack: {
    minWidth: { default: "unset", "@media (max-width: 620px)": "44px" },
    minHeight: { default: "unset", "@media (max-width: 620px)": "26px" },
  },
  phoneThumb: {
    minWidth: { default: "unset", "@media (max-width: 620px)": "20px" },
    minHeight: { default: "unset", "@media (max-width: 620px)": "20px" },
  },
  /**
   * On the phone step the thumb is the 20px mark inside the 44px pill, so every
   * size travels `translateX(18px)` (44 − 20 − 2 × 2 inset). The `default` keeps
   * that size's own desktop travel: a shared rule that fell back to
   * `translateX(0px)` would win StyleX's one-property ranking and pin the thumb
   * to the left on a desktop viewport, where the media rule never paints.
   */
  densePhoneShift: {
    transform: {
      default: "translateX(8px)",
      "@media (max-width: 620px)": "translateX(18px)",
    },
  },
  smPhoneShift: {
    transform: {
      default: "translateX(10px)",
      "@media (max-width: 620px)": "translateX(18px)",
    },
  },
  mdPhoneShift: {
    transform: {
      default: "translateX(13px)",
      "@media (max-width: 620px)": "translateX(18px)",
    },
  },
  // Each step needs its own travel: track width - thumb width - 2 * inset.
  denseShift: {
    transform: "translateX(8px)",
  },
  smShift: {
    transform: "translateX(10px)",
  },
  mdShift: {
    transform: "translateX(13px)",
  },
});

const TRACK_BY_SIZE = {
  dense: toggle.denseTrack,
  sm: toggle.smTrack,
  md: toggle.mdTrack,
} as const;

const THUMB_BY_SIZE = {
  dense: toggle.denseThumb,
  sm: toggle.smThumb,
  md: toggle.mdThumb,
} as const;

const SHIFT_BY_SIZE = {
  dense: toggle.denseShift,
  sm: toggle.smShift,
  md: toggle.mdShift,
} as const;

const PHONE_SHIFT_BY_SIZE = {
  dense: toggle.densePhoneShift,
  sm: toggle.smPhoneShift,
  md: toggle.mdPhoneShift,
} as const;

/**
 * An on/off control with `role="switch"`, for a setting that takes effect the
 * moment it is flipped. Something inside a form that is applied on submit is a
 * `Checkbox`; one of several mutually exclusive modes is a `SegmentedControl`.
 *
 * The label belongs to the control because every reported call site — the grid
 * lab's toggle, a workflow port's "required" — had one, and the `<label>` wrapper
 * is what makes the text clickable.
 */
export function Switch({
  checked,
  onCheckedChange,
  label,
  disabled = false,
  size = "md",
  name,
  phoneTouch: phone = false,
  title,
  onClick,
  className,
  xstyle,
  ...props
}: SwitchProps) {
  // A `role="switch"` is not a labelable element, so the `<label>` around this
  // control hands its text to the hidden input and not to the switch. Pointing
  // `aria-labelledby` at the label is what makes
  // `getByRole("switch", { name: "Show grid lines" })` find the switch, and not
  // nothing at all.
  const id = React.useId();
  const labelId = label == null ? undefined : id;
  const on = checked;
  const root = stylex.props(
    toggle.root,
    toggle[size],
    phone ? phoneTouch.on : null,
    disabled ? toggle.disabled : null,
    xstyle,
  );
  const track = stylex.props(
    toggle.track,
    toggle.focusRing,
    TRACK_BY_SIZE[size],
    phone ? toggle.phoneTrack : null,
    disabled ? toggle.trackDisabled : checked ? toggle.on : toggle.off,
  );
  const thumb = stylex.props(
    toggle.thumb,
    THUMB_BY_SIZE[size],
    phone ? toggle.phoneThumb : null,
    on ? toggle.thumbOn : null,
    on ? (phone ? PHONE_SHIFT_BY_SIZE[size] : SHIFT_BY_SIZE[size]) : null,
    disabled ? toggle.thumbDisabled : null,
  );

  return (
    <label
      className={joinClassNames(root.className, className)}
      style={root.style}
    >
      <BaseSwitch.Root
        title={title}
        onClick={onClick}
        checked={checked}
        // Base UI hands the change details as a second argument; the kit's own
        // contract is the value alone, so a call site cannot lean on them.
        onCheckedChange={(next) => onCheckedChange(next)}
        disabled={disabled}
        name={name}
        aria-label={props["aria-label"]}
        aria-labelledby={props["aria-labelledby"] ?? labelId}
        className={track.className}
        style={track.style}
      >
        <BaseSwitch.Thumb className={thumb.className} style={thumb.style} />
      </BaseSwitch.Root>
      {label != null ? (
        <span {...stylex.props(toggle.label)} id={labelId}>
          {label}
        </span>
      ) : null}
    </label>
  );
}
