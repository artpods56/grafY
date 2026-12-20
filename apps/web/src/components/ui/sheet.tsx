"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Drawer } from "@base-ui/react/drawer";
import { X } from "lucide-react";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { IconButton } from "./button";

/**
 * A snap point: a fraction of the viewport height (0–1), a pixel count above 1,
 * or a `px`/`rem` string. Base UI's drawer measures them.
 */
export type SheetSnapPoint = number | string;

export type SheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The edge the sheet comes from. Default "bottom". */
  side?: "bottom" | "right";
  /**
   * A modal sheet dims the page, traps focus and sits on the modal layer (60). A
   * non-modal one (a panel on a phone) leaves the canvas usable around it and sits
   * on the overlay-panel layer (30). Default true.
   */
  modal?: boolean;
  /**
   * "frame": between the project bar and the bottom bar
   * (`--grafy-project-bar-height`, `--grafy-bottom-bar-height`). "screen": the
   * whole screen, for Settings on a phone. Default "frame".
   */
  extent?: "frame" | "screen";
  /** The heading, and the sheet's accessible name. */
  title: React.ReactNode;
  /**
   * Keep `title` as the accessible name and do not show it. The activity bar
   * already names the Files, Steps and Runs sheets.
   */
  hideTitle?: boolean;
  /** More of the header after the title: a view switcher, an action. */
  header?: React.ReactNode;
  /** The close button's label. Default "Close". */
  closeLabel?: string;
  /** Where a bottom sheet may rest, e.g. `[0.5, 1]` for half and full. */
  snapPoints?: readonly SheetSnapPoint[];
  /** The resting snap point, when the caller controls it. */
  snapPoint?: SheetSnapPoint | null;
  defaultSnapPoint?: SheetSnapPoint | null;
  onSnapPointChange?: (snapPoint: SheetSnapPoint | null) => void;
  /** Sets the popup's id, so a trigger can point at it with `aria-controls`. */
  id?: string;
  /**
   * Where a swipe may start. "sheet" (the default): anywhere but a scrolled
   * list. "header": only the handle band and the header, so a body full of
   * rows, fields or a canvas preview never drags the sheet.
   */
  swipeArea?: "sheet" | "header";
  /** Data attributes for the popup, e.g. a caller's layout marker. */
  popupAttributes?: Readonly<Record<`data-${string}`, string>>;
  children: React.ReactNode;
};

const s = stylex.create({
  viewport: {
    position: "fixed",
    inset: 0,
  },
  /**
   * A frame sheet lives between the project bar and the bottom bar, so its
   * snap points (fractions of the viewport) measure that area: 0.5 is half of
   * what is between the bars, not half the screen.
   */
  viewportFrame: {
    top: "calc(var(--grafy-project-bar-height, 0px) + env(safe-area-inset-top, 0px))",
    bottom: "var(--grafy-bottom-bar-height, 0px)",
    // Keep the bottom bar usable without making this viewport a scroll
    // container that the browser can move when a header control gets focus.
    overflow: "clip",
  },
  viewportModal: { zIndex: layers.modal },
  viewportPassive: {
    zIndex: layers.overlayPanel,
    // The page stays usable around a non-modal sheet.
    pointerEvents: "none",
  },
  backdrop: {
    position: "fixed",
    inset: 0,
    backgroundColor: "light-dark(rgba(17, 17, 17, 0.32), rgba(0, 0, 0, 0.55))",
    opacity: {
      default: 1,
      ":is([data-starting-style], [data-ending-style])": 0,
    },
    transitionProperty: "opacity",
    transitionDuration: {
      default: "240ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
  },
  popup: {
    position: "absolute",
    display: "flex",
    flexDirection: "column",
    boxSizing: "border-box",
    overflow: "hidden",
    pointerEvents: "auto",
    outline: "none",
    backgroundColor: tokens.colorSurface,
    color: tokens.colorText,
    borderWidth: 0,
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    boxShadow: tokens.shadowNodeRaised,
    transitionProperty: "transform",
    transitionDuration: {
      default: "240ms",
      ":is([data-swiping])": "0ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    transitionTimingFunction: "var(--grafy-side-panel-ease, ease)",
  },
  bottom: {
    insetInline: 0,
    borderTopWidth: 1,
    borderTopLeftRadius: tokens.radiusLg,
    borderTopRightRadius: tokens.radiusLg,
    transform: {
      default:
        "translateY(calc(var(--drawer-snap-point-offset, 0px) + var(--drawer-swipe-movement-y, 0px)))",
      ":is([data-starting-style], [data-ending-style])": "translateY(100%)",
    },
  },
  bottomFrame: {
    bottom: 0,
    height: "100%",
    // The drawer translates its full height to reach a snap point. Its
    // non-inherited offset is available on the popup itself. Reserve that
    // part so scrolling and focus stay inside the visible frame.
    paddingBottom: "var(--drawer-snap-point-offset, 0px)",
  },
  bottomScreen: {
    bottom: 0,
    height: "100dvh",
    borderTopLeftRadius: 0,
    borderTopRightRadius: 0,
    borderTopWidth: 0,
    paddingTop: "env(safe-area-inset-top, 0px)",
  },
  right: {
    insetInlineEnd: 0,
    width: "min(360px, calc(100vw - 48px))",
    borderInlineStartWidth: 1,
    borderTopLeftRadius: tokens.radiusLg,
    borderBottomLeftRadius: tokens.radiusLg,
    transform: {
      default: "translateX(var(--drawer-swipe-movement-x, 0px))",
      ":is([data-starting-style], [data-ending-style])": "translateX(100%)",
    },
  },
  rightFrame: {
    top: "calc(var(--grafy-project-bar-height, 0px) + env(safe-area-inset-top, 0px))",
    bottom: "var(--grafy-bottom-bar-height, 0px)",
  },
  rightScreen: {
    insetBlock: 0,
    paddingTop: "env(safe-area-inset-top, 0px)",
  },
  handle: {
    alignSelf: "center",
    flexShrink: 0,
    width: "36px",
    height: "4px",
    marginTop: tokens.space2,
    borderRadius: "999px",
    backgroundColor: tokens.colorBorderStrong,
  },
  header: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: tokens.space2,
    minHeight: "48px",
    paddingInlineStart: tokens.space4,
    paddingInlineEnd: tokens.space2,
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  title: {
    flex: 1,
    minWidth: 0,
    margin: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeLg,
    fontWeight: 600,
    lineHeight: "24px",
  },
  titleHidden: {
    position: "absolute",
    width: "1px",
    height: "1px",
    padding: 0,
    margin: "-1px",
    overflow: "hidden",
    borderWidth: 0,
    clip: "rect(0, 0, 0, 0)",
    whiteSpace: "nowrap",
  },
  headerTitleHidden: {
    justifyContent: "flex-end",
  },
  headerExtra: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    flexShrink: 0,
  },
  headerOnly: {
    flex: 1,
    minWidth: 0,
    alignSelf: "stretch",
  },
  /**
   * The compact chrome target: 44px in the compact frame (a phone upright or on
   * its side) and under a coarse pointer. One rule, so the two never fight over
   * `min-height`.
   */
  closeTarget: {
    minWidth: {
      default: "unset",
      [breakpoints.compact]: "44px",
      [breakpoints.coarse]: "44px",
    },
    minHeight: {
      default: "unset",
      [breakpoints.compact]: "44px",
      [breakpoints.coarse]: "44px",
    },
  },
  body: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    overscrollBehavior: "contain",
    // Clear the home indicator when no bottom bar already does.
    paddingBottom:
      "max(0px, calc(env(safe-area-inset-bottom, 0px) - var(--grafy-bottom-bar-height, 0px)))",
  },
});

/**
 * A sheet from the bottom or the right edge, over Base UI's drawer: panels and
 * menus on a phone, the right-hand overlay panel, full-screen Settings. Its
 * header carries `data-cell-canvas-chrome`, so a gesture that starts on it never
 * reaches the canvas underneath.
 */
export function Sheet({
  open,
  onOpenChange,
  side = "bottom",
  modal = true,
  extent = "frame",
  title,
  hideTitle = false,
  header,
  closeLabel = "Close",
  snapPoints,
  snapPoint,
  defaultSnapPoint,
  onSnapPointChange,
  id,
  swipeArea = "sheet",
  popupAttributes,
  children,
}: SheetProps) {
  const bottom = side === "bottom";
  const geometry = bottom
    ? [s.bottom, extent === "screen" ? s.bottomScreen : s.bottomFrame]
    : [s.right, extent === "screen" ? s.rightScreen : s.rightFrame];
  const snapProps =
    snapPoints === undefined
      ? {}
      : {
          snapPoints: [...snapPoints],
          ...(snapPoint === undefined ? {} : { snapPoint }),
          ...(defaultSnapPoint === undefined ? {} : { defaultSnapPoint }),
          ...(onSnapPointChange === undefined
            ? {}
            : {
                onSnapPointChange: (next: SheetSnapPoint | null) =>
                  onSnapPointChange(next),
              }),
        };

  return (
    <Drawer.Root
      open={open}
      onOpenChange={(next) => onOpenChange(next)}
      modal={modal}
      // A non-modal sheet stays open while the page around it is used.
      disablePointerDismissal={!modal}
      swipeDirection={bottom ? "down" : "right"}
      {...snapProps}
    >
      <Drawer.Portal>
        <Drawer.Viewport
          {...stylex.props(
            s.viewport,
            bottom && extent === "frame" && s.viewportFrame,
            modal ? s.viewportModal : s.viewportPassive,
          )}
        >
          {modal ? <Drawer.Backdrop {...stylex.props(s.backdrop)} /> : null}
          <Drawer.Popup
            id={id}
            data-side={side}
            {...popupAttributes}
            {...stylex.props(s.popup, ...geometry)}
          >
            {bottom ? (
              <span aria-hidden="true" {...stylex.props(s.handle)} />
            ) : null}
            <div
              data-cell-canvas-chrome=""
              {...stylex.props(s.header, hideTitle && s.headerTitleHidden)}
            >
              <Drawer.Title
                {...stylex.props(hideTitle ? s.titleHidden : s.title)}
              >
                {title}
              </Drawer.Title>
              {header ? (
                <div
                  {...stylex.props(s.headerExtra, hideTitle && s.headerOnly)}
                >
                  {header}
                </div>
              ) : null}
              <Drawer.Close
                render={
                  <IconButton
                    label={closeLabel}
                    size="md"
                    xstyle={s.closeTarget}
                  />
                }
              >
                <X size={16} />
              </Drawer.Close>
            </div>
            <Drawer.Content
              {...(swipeArea === "header"
                ? { "data-base-ui-swipe-ignore": "" }
                : {})}
              {...stylex.props(s.body)}
            >
              {children}
            </Drawer.Content>
          </Drawer.Popup>
        </Drawer.Viewport>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
