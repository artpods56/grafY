"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { X } from "lucide-react";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { cx } from "@/lib/utils";
import { IconButton } from "./button";
import { phoneTouch } from "./touch-target";

const s = stylex.create({
  overlay: {
    position: "fixed",
    zIndex: 100,
    inset: 0,
    backgroundColor: "light-dark(rgba(17, 17, 17, 0.32), rgba(0, 0, 0, 0.55))",
  },
  content: {
    position: "fixed",
    zIndex: 100,
    left: "50%",
    top: "50%",
    transform: "translate(-50%, -50%)",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
    border: `1px solid ${tokens.colorBorder}`,
    display: "flex",
    flexDirection: "column",
    overflow: "hidden",
    maxWidth: {
      default: "92vw",
      "@media (max-width: 620px)": "calc(100vw - 24px)",
    },
    height: "auto",
    maxHeight: {
      default: "85vh",
      "@media (max-width: 620px)": "calc(100dvh - 32px)",
    },
  },
  sizeCompact: {
    width: {
      default: "430px",
      "@media (max-width: 620px)": "100vw",
    },
  },
  sizeDefault: {
    width: {
      default: "640px",
      "@media (max-width: 620px)": "100vw",
    },
  },
  sizeForm: {
    width: {
      default: "520px",
      "@media (max-width: 620px)": "100vw",
    },
  },
  sizeWide: {
    width: {
      default: "min(960px, 94vw)",
      "@media (max-width: 620px)": "calc(100vw - 24px)",
    },
    maxWidth: {
      default: "94vw",
      "@media (max-width: 620px)": "calc(100vw - 24px)",
    },
    maxHeight: {
      default: "90vh",
      "@media (max-width: 620px)": "calc(100dvh - 32px)",
    },
  },
  sizeViewport: {
    width: {
      default: "min(1340px, calc(100vw - 28px))",
      "@media (max-width: 720px)": "calc(100vw - 16px)",
    },
    maxWidth: "none",
    height: {
      default: "min(900px, calc(100svh - 28px))",
      "@media (max-width: 720px)": "calc(100svh - 16px)",
    },
    maxHeight: "none",
  },
  sizeCatalog: {
    width: "min(1040px, calc(100vw - 24px))",
    maxWidth: "none",
    height: "min(680px, calc(100dvh - 40px))",
    maxHeight: "none",
  },
  header: {
    paddingTop: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-top, 0px))`,
    },
    paddingRight: {
      default: tokens.space6,
      "@media (max-width: 620px)": `calc(60px + env(safe-area-inset-right, 0px))`,
    },
    paddingBottom: tokens.space2,
    paddingLeft: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-left, 0px))`,
    },
  },
  title: {
    fontSize: tokens.fontSizeLg,
    fontWeight: 700,
    color: tokens.colorText,
    lineHeight: 1.3,
  },
  description: {
    fontSize: tokens.fontSizeSm,
    color: tokens.colorMuted,
    marginTop: tokens.space1,
  },
  body: {
    paddingTop: tokens.space2,
    paddingRight: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-right, 0px))`,
    },
    paddingBottom: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-bottom, 0px))`,
    },
    paddingLeft: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-left, 0px))`,
    },
    overflow: "auto",
    flex: 1,
  },
  /**
   * Only the anchor. The box, the quiet colour, and the 44px phone target come
   * from `IconButton size="md"` and `phoneTouch.square`, not from here.
   */
  close: {
    position: "absolute",
    top: {
      default: tokens.space3,
      "@media (max-width: 620px)": `calc(${tokens.space1} + env(safe-area-inset-top, 0px))`,
    },
    right: {
      default: tokens.space3,
      "@media (max-width: 620px)": `calc(${tokens.space1} + env(safe-area-inset-right, 0px))`,
    },
  },
  /**
   * A strip inside the popup, not a fixed control over it. It only sizes
   * itself: the popup's `size` still owns the frame.
   */
  backdropAction: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "flex-start",
    minWidth: 0,
    paddingTop: tokens.space2,
    paddingRight: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-right, 0px))`,
    },
    paddingBottom: {
      default: tokens.space3,
      "@media (max-width: 620px)": `calc(${tokens.space3} + env(safe-area-inset-bottom, 0px))`,
    },
    paddingLeft: {
      default: tokens.space4,
      "@media (max-width: 620px)": `calc(${tokens.space4} + env(safe-area-inset-left, 0px))`,
    },
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
});

export const Dialog = DialogPrimitive.Root;

const DialogBackdropActionContext = React.createContext<
  (() => React.ReactNode) | null
>(null);

/**
 * Optional control rendered in a footer inside every open popup, so global
 * chrome (like in-app feedback) stays in the dialog's focus scope and does
 * not cover the dialog's own controls.
 */
export const DialogBackdropActionProvider =
  DialogBackdropActionContext.Provider;

export function useDialogBackdropAction(): (() => React.ReactNode) | null {
  return React.useContext(DialogBackdropActionContext);
}

/** The provided action, or nothing when `hide` is set or no provider supplied one. */
export function DialogBackdropActionSlot({ hide = false }: { hide?: boolean }) {
  const renderBackdropAction = useDialogBackdropAction();
  if (hide || renderBackdropAction === null) return null;
  const action = renderBackdropAction();
  if (action == null) return null;
  return <div {...stylex.props(s.backdropAction)}>{action}</div>;
}

export type DialogContentSize =
  "compact" | "default" | "form" | "wide" | "catalog" | "viewport";

const dialogSizeStyles = {
  compact: s.sizeCompact,
  default: s.sizeDefault,
  form: s.sizeForm,
  wide: s.sizeWide,
  catalog: s.sizeCatalog,
  viewport: s.sizeViewport,
} satisfies Record<DialogContentSize, stylex.StyleXStyles>;

export const DialogContent = React.forwardRef<
  HTMLDivElement,
  Omit<
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Popup>,
    "className"
  > & {
    className?: string;
    size?: DialogContentSize;
    hideBackdropAction?: boolean;
  }
>(
  (
    {
      className,
      children,
      size = "default",
      hideBackdropAction = false,
      ...props
    },
    ref,
  ) => {
    return (
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          className={cx(
            stylex.props(s.overlay).className,
            "grafy-dialog-backdrop",
          )}
        />
        <DialogPrimitive.Popup
          ref={ref}
          className={cx(
            stylex.props(s.content, dialogSizeStyles[size]).className,
            "grafy-dialog-popup",
            className,
          )}
          {...props}
        >
          {children}
          <DialogBackdropActionSlot hide={hideBackdropAction} />
          <DialogPrimitive.Close
            render={
              <IconButton
                label="Close"
                variant="ghost"
                size="md"
                xstyle={[s.close, phoneTouch.square]}
              />
            }
          >
            <X size={16} />
          </DialogPrimitive.Close>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    );
  },
);
DialogContent.displayName = "DialogContent";

export function DialogHeader({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cx(stylex.props(s.header).className, className)}
      {...props}
    />
  );
}

export const DialogTitle = React.forwardRef<
  HTMLHeadingElement,
  Omit<
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Title>,
    "className"
  > & {
    className?: string;
  }
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Title
    ref={ref}
    className={cx(stylex.props(s.title).className, className)}
    {...props}
  />
));
DialogTitle.displayName = "DialogTitle";

export const DialogDescription = React.forwardRef<
  HTMLParagraphElement,
  Omit<
    React.ComponentPropsWithoutRef<typeof DialogPrimitive.Description>,
    "className"
  > & {
    className?: string;
  }
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Description
    ref={ref}
    className={cx(stylex.props(s.description).className, className)}
    {...props}
  />
));
DialogDescription.displayName = "DialogDescription";

export function DialogBody({
  className,
  ...props
}: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div className={cx(stylex.props(s.body).className, className)} {...props} />
  );
}
