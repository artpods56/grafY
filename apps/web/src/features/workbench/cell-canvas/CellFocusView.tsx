"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Columns2, Minus, Plus, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { Surface } from "@/components/ui/surface";
import { phoneTouch } from "@/components/ui/touch-target";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  MAX_FOCUS_SCALE,
  MIN_FOCUS_SCALE,
  type FocusFit,
  defaultFocusScale,
  focusCardCells,
  focusCompare,
  focusDrop,
  stepFocusScale,
} from "./card-focus";
import { CELL_SIZE, type CellCardModel } from "./cell-model";

/**
 * The focus view: the focused cards (one, or two side by side) over the
 * dimmed canvas, each drawn again at a box sized for its pane and scaled to a
 * reading size. See `card-focus.ts` for the state and the sizing rules.
 *
 * It sits at z-index 60: over the workbench chrome, under menus (80) and
 * dialogs (100), so a card's own "⋯" menu, a popped-out field or the TIFF
 * fullscreen still open over it.
 *
 * Under the workbench's 720px breakpoint the controls are a flat bar across
 * the top and two panes stack; above it they are a small raised group in the
 * corner and the panes sit side by side.
 */
const s = stylex.create({
  // Near-opaque: the canvas is context, not something to read through.
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: 60,
    backgroundColor: `color-mix(in srgb, ${tokens.colorBg} 88%, transparent)`,
    backdropFilter: "blur(18px)",
    WebkitBackdropFilter: "blur(18px)",
  },
  stage: {
    position: "fixed",
    inset: 0,
    zIndex: 60,
    display: "flex",
    flexDirection: "column",
    gap: { default: tokens.space2, "@media (max-width: 720px)": 0 },
    boxSizing: "border-box",
    paddingTop: {
      default: `max(${tokens.space3}, env(safe-area-inset-top, 0px))`,
      "@media (max-width: 720px)": "env(safe-area-inset-top, 0px)",
    },
    paddingRight: {
      default: tokens.space3,
      "@media (max-width: 720px)": "env(safe-area-inset-right, 0px)",
    },
    paddingBottom: "env(safe-area-inset-bottom, 0px)",
    paddingLeft: {
      default: tokens.space3,
      "@media (max-width: 720px)": "env(safe-area-inset-left, 0px)",
    },
    outline: "none",
  },
  bar: {
    flexShrink: 0,
    alignSelf: { default: "flex-end", "@media (max-width: 720px)": "stretch" },
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
    // Flat and edge to edge on a phone.
    height: { default: "auto", "@media (max-width: 720px)": "44px" },
    paddingInline: {
      default: null,
      "@media (max-width: 720px)": tokens.space1,
    },
    borderRadius: { default: null, "@media (max-width: 720px)": 0 },
    borderTopWidth: { default: null, "@media (max-width: 720px)": 0 },
    borderLeftWidth: { default: null, "@media (max-width: 720px)": 0 },
    borderRightWidth: { default: null, "@media (max-width: 720px)": 0 },
  },
  barGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
  },
  scaleReset: {
    minWidth: "48px",
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorMuted,
  },
  divider: {
    width: "1px",
    alignSelf: "stretch",
    marginBlock: "4px",
    marginInline: "2px",
    backgroundColor: tokens.colorDivider,
  },
  menuLabel: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
  },
  panes: {
    flexGrow: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: { default: "row", "@media (max-width: 720px)": "column" },
  },
  paneRule: {
    flexShrink: 0,
    backgroundColor: tokens.colorBorderStrong,
    width: { default: "1px", "@media (max-width: 720px)": "100%" },
    height: { default: "auto", "@media (max-width: 720px)": "1px" },
    alignSelf: "stretch",
  },
  pane: {
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
  },
  // Split only: which card this pane holds, and the way to drop it. It stays
  // put while the card under it scrolls.
  paneHeader: {
    flexShrink: 0,
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
    height: { default: "32px", "@media (max-width: 720px)": "44px" },
    paddingInline: tokens.space3,
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
  },
  paneTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
  },
  // The card is centred across and scrolls down when it is taller.
  paneScroll: {
    position: "relative",
    flexGrow: 1,
    minHeight: 0,
    display: "grid",
    justifyItems: "center",
    alignItems: "start",
    overflowX: "hidden",
    overflowY: "auto",
    overscrollBehavior: "contain",
    scrollbarWidth: "thin",
    padding: {
      default: tokens.space3,
      "@media (max-width: 720px)": tokens.space2,
    },
  },
  fadeTop: {
    maskImage: "linear-gradient(to bottom, transparent, black 20px)",
  },
  fadeBottom: {
    maskImage: "linear-gradient(to top, transparent, black 20px)",
  },
  fadeBoth: {
    maskImage:
      "linear-gradient(to bottom, transparent, black 20px, black calc(100% - 20px), transparent)",
  },
  cardBox: {
    position: "relative",
  },
  cardScale: {
    position: "absolute",
    top: 0,
    left: 0,
    transformOrigin: "0 0",
  },
});

export interface CellFocusViewProps {
  /** The focused cards, in pane order; empty closes the view. */
  cards: readonly CellCardModel[];
  /** The other cards on the canvas, offered by "Compare with". */
  candidates: readonly CellCardModel[];
  /** How a card takes its pane: see `focusFitFor`. */
  fitFor: (card: CellCardModel) => FocusFit;
  /** Draws one focused card at the given size, in cells. */
  renderCard: (
    card: CellCardModel,
    cells: { widthCells: number; heightCells: number },
  ) => React.ReactNode;
  onChange: (cardIds: string[]) => void;
}

/** The popup is portalled out of the canvas DOM but not out of its React tree. */
const stopCanvasGesture = (event: React.SyntheticEvent) => {
  event.stopPropagation();
};

export function CellFocusView(props: CellFocusViewProps) {
  const { cards, onChange } = props;
  const stageRef = React.useRef<HTMLDivElement | null>(null);
  return (
    <DialogPrimitive.Root
      open={cards.length > 0}
      onOpenChange={(open) => {
        if (!open) onChange([]);
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          data-cell-focus-backdrop=""
          className={`${stylex.props(s.backdrop).className} grafy-dialog-backdrop`}
        />
        <DialogPrimitive.Popup
          ref={stageRef}
          // Focus the stage, not the first zoom button, so opening does not
          // light a focus ring; Tab still reaches every control.
          initialFocus={stageRef}
          data-cell-focus-view=""
          className={`${stylex.props(s.stage).className} grafy-focus-stage`}
          onPointerDown={stopCanvasGesture}
          onWheel={stopCanvasGesture}
        >
          {cards.length > 0 ? <FocusStage {...props} /> : null}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

/** The bar and the panes; mounted only while open, so the zoom resets each time. */
function FocusStage({
  cards,
  candidates,
  fitFor,
  renderCard,
  onChange,
}: CellFocusViewProps) {
  const [chosenScale, setChosenScale] = React.useState<number | null>(null);
  const [paneWidth, setPaneWidth] = React.useState<number | null>(null);
  const fits = cards.map((card) => fitFor(card));
  const showScaleControls = !fits.every((fit) => fit.selfZoom === true);
  const scale =
    (showScaleControls ? chosenScale : null) ??
    (paneWidth ? defaultFocusScale(paneWidth) : 1);
  const ids = cards.map((card) => card.id);
  const split = cards.length > 1;
  const others = candidates.filter((card) => !ids.includes(card.id));

  return (
    <>
      {/* The dialog's name; each card already shows its own title. A hidden
          node still names the dialog through aria-labelledby. */}
      <DialogPrimitive.Title render={<span />} hidden>
        {cards.map((card) => card.title).join(" and ")}
      </DialogPrimitive.Title>
      <Surface
        tone="raised"
        shape="md"
        padding="xs"
        data-cell-focus-bar=""
        xstyle={s.bar}
      >
        {showScaleControls ? (
          <div {...stylex.props(s.barGroup)}>
            <IconButton
              label="Smaller"
              size="sm"
              variant="ghost"
              xstyle={phoneTouch.rail}
              disabled={scale <= MIN_FOCUS_SCALE}
              onClick={() => setChosenScale(stepFocusScale(scale, -1))}
            >
              <Minus size={14} />
            </IconButton>
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-cell-focus-scale=""
              title="Reset to the default size"
              xstyle={[s.scaleReset, phoneTouch.rail]}
              onClick={() => setChosenScale(null)}
            >
              {Math.round(scale * 100)}%
            </Button>
            <IconButton
              label="Larger"
              size="sm"
              variant="ghost"
              xstyle={phoneTouch.rail}
              disabled={scale >= MAX_FOCUS_SCALE}
              onClick={() => setChosenScale(stepFocusScale(scale, 1))}
            >
              <Plus size={14} />
            </IconButton>
          </div>
        ) : null}
        <div {...stylex.props(s.barGroup)}>
          {showScaleControls ? (
            <span aria-hidden="true" {...stylex.props(s.divider)} />
          ) : null}
          {others.length > 0 ? (
            <Menu>
              <MenuTrigger
                render={
                  <IconButton
                    label={
                      split
                        ? "Compare with another card"
                        : "Compare side by side"
                    }
                    size="sm"
                    variant="ghost"
                    xstyle={phoneTouch.rail}
                  />
                }
              >
                <Columns2 size={14} />
              </MenuTrigger>
              <MenuContent side="bottom" align="end">
                <MenuGroup>
                  <MenuGroupLabel xstyle={s.menuLabel}>
                    {split ? "Replace the second card with" : "Compare with"}
                  </MenuGroupLabel>
                  {others.map((card) => (
                    <MenuItem
                      key={card.id}
                      onClick={() => onChange(focusCompare(ids, card.id))}
                    >
                      {card.title}
                    </MenuItem>
                  ))}
                </MenuGroup>
              </MenuContent>
            </Menu>
          ) : null}
          <DialogPrimitive.Close
            render={
              <IconButton
                label="Close focus"
                size="sm"
                variant="ghost"
                xstyle={phoneTouch.rail}
              />
            }
          >
            <X size={15} />
          </DialogPrimitive.Close>
        </div>
      </Surface>
      <div {...stylex.props(s.panes)}>
        {cards.map((card, index) => (
          <React.Fragment key={card.id}>
            {index > 0 ? (
              <div
                aria-hidden="true"
                data-cell-focus-rule=""
                {...stylex.props(s.paneRule)}
              />
            ) : null}
            <FocusPane
              card={card}
              fit={fits[index] ?? fitFor(card)}
              scale={scale}
              renderCard={renderCard}
              onWidth={index === 0 ? setPaneWidth : undefined}
              onClose={
                split ? () => onChange(focusDrop(ids, card.id)) : undefined
              }
            />
          </React.Fragment>
        ))}
      </div>
    </>
  );
}

function FocusPane({
  card,
  fit,
  scale,
  renderCard,
  onWidth,
  onClose,
}: {
  card: CellCardModel;
  fit: FocusFit;
  scale: number;
  renderCard: CellFocusViewProps["renderCard"];
  onWidth?: (width: number) => void;
  /** Split only: drops this pane. */
  onClose?: () => void;
}) {
  const scrollRef = React.useRef<HTMLDivElement | null>(null);
  const [size, setSize] = React.useState<{
    width: number;
    height: number;
  } | null>(null);
  const [overflow, setOverflow] = React.useState({ up: false, down: false });

  const readOverflow = React.useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const up = scroller.scrollTop > 1;
    const down =
      scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 1;
    setOverflow((previous) =>
      previous.up === up && previous.down === down ? previous : { up, down },
    );
  }, []);

  React.useLayoutEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    // The content box, inside the scroller's padding, is what the card fills.
    const measure = () => {
      const style = getComputedStyle(scroller);
      const width =
        scroller.clientWidth -
        parseFloat(style.paddingLeft) -
        parseFloat(style.paddingRight);
      const height =
        scroller.clientHeight -
        parseFloat(style.paddingTop) -
        parseFloat(style.paddingBottom);
      setSize((previous) =>
        previous && previous.width === width && previous.height === height
          ? previous
          : { width, height },
      );
      onWidth?.(width);
      readOverflow();
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(scroller);
    return () => observer.disconnect();
  }, [onWidth, readOverflow]);

  const cells = size ? focusCardCells(size, scale, card, fit) : null;
  // A new size can change whether the card overflows.
  React.useLayoutEffect(readOverflow, [
    cells?.heightCells,
    scale,
    readOverflow,
  ]);

  let fade: stylex.StyleXStyles = null;
  if (overflow.up && overflow.down) fade = s.fadeBoth;
  else if (overflow.up) fade = s.fadeTop;
  else if (overflow.down) fade = s.fadeBottom;

  return (
    <section
      data-cell-focus-pane={card.id}
      aria-label={card.title}
      {...stylex.props(s.pane)}
    >
      {onClose ? (
        <div data-cell-focus-pane-header="" {...stylex.props(s.paneHeader)}>
          <span title={card.title} {...stylex.props(s.paneTitle)}>
            {card.title}
          </span>
          <IconButton
            label={`Close ${card.title}`}
            size="xs"
            variant="ghost"
            xstyle={phoneTouch.rail}
            onClick={onClose}
          >
            <X size={13} />
          </IconButton>
        </div>
      ) : null}
      <div
        ref={scrollRef}
        data-cell-focus-scroll=""
        onScroll={readOverflow}
        {...stylex.props(s.paneScroll, fade)}
      >
        {cells ? (
          <div
            {...stylex.props(s.cardBox)}
            style={{
              width: cells.widthCells * CELL_SIZE * scale,
              height: cells.heightCells * CELL_SIZE * scale,
            }}
          >
            <div
              {...stylex.props(s.cardScale)}
              style={{
                width: cells.widthCells * CELL_SIZE,
                height: cells.heightCells * CELL_SIZE,
                transform: `scale(${scale})`,
              }}
            >
              {renderCard(card, cells)}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}
