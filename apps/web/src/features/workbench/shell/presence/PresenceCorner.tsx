"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import { X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { TooltipProvider } from "@/components/ui/tooltip";
import { formatList, t } from "@/lib/i18n";
import { breakpoints } from "@/lib/stylex/breakpoints.stylex";
import { layers } from "@/lib/stylex/layers.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  presenceInlineLabel,
  presenceLabel,
  type PresencePerson,
} from "../../collaboration";
import { fitClearanceProps } from "../canvas-host/canvas-dom-contract";

import { MoreAvatar, ParticipantAvatar } from "./ParticipantAvatar";
import {
  PRESENCE_CONTROLS_ATTR,
  type PresenceFollow,
} from "./usePresenceFollow";

const SHOWN = 4;
const SHOWN_COMPACT = 2;

export interface PresenceCornerProps {
  readonly presence: PresenceFollow;
  readonly openGraphId: string | null;
  readonly graphName: (graphId: string) => string | null;
  readonly nodeName: (nodeId: string) => string | null;
  /** Titles of the open Graph's saved Views, for a view session's detail. */
  readonly viewTitle?: (viewId: string) => string | null;
  /** Why another Graph cannot be opened now, or null. */
  readonly switchBlocked: string | null;
  readonly compact?: boolean;
  /**
   * Inline in the project bar (while the Stage covers the canvas's corner)
   * instead of floating on the canvas: no frame, no canvas clearance.
   */
  readonly variant?: "corner" | "bar";
  /** Releases a local copy of shared filters and temporary results. */
  readonly onClearInspection?: (() => void) | null;
  /**
   * Takes over a followed View session. When set and the chip's person is the
   * followed one, the chip carries a "Take over" button beside the stop.
   */
  readonly onTakeOver?: (() => void) | null;
}

const s = stylex.create({
  corner: {
    position: "absolute",
    top: "12px",
    right: "calc(16px + env(safe-area-inset-right, 0px))",
    zIndex: layers.canvasChrome,
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    maxWidth: "calc(100% - 32px)",
  },
  stack: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    minWidth: "44px",
    minHeight: { default: "36px", [breakpoints.coarse]: "44px" },
    padding: 0,
    justifyContent: "flex-end",
    borderWidth: 0,
    borderRadius: "999px",
    backgroundColor: "transparent",
    cursor: "pointer",
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccent}`,
    },
    outlineOffset: "1px",
  },
  marks: {
    display: "inline-flex",
    borderRadius: "999px",
    filter: {
      default: "drop-shadow(0 1px 2px rgba(0, 0, 0, 0.14))",
      ":hover": "drop-shadow(0 2px 5px rgba(0, 0, 0, 0.22))",
    },
  },
  positioner: { zIndex: layers.popups },
  list: {
    boxSizing: "border-box",
    width: "min(320px, calc(100vw - 24px))",
    maxHeight: "min(420px, var(--available-height))",
    overflowY: "auto",
    padding: tokens.space1,
    outline: "none",
  },
  title: {
    margin: 0,
    paddingInline: tokens.space2,
    paddingBlock: "6px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
  },
  rows: { margin: 0, padding: 0, listStyle: "none" },
  row: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    paddingInlineEnd: tokens.space1,
    borderRadius: tokens.radiusMd,
    backgroundColor: { default: "transparent", ":hover": tokens.colorHover },
  },
  jump: {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    flexGrow: 1,
    minWidth: 0,
    minHeight: { default: "46px", [breakpoints.coarse]: "52px" },
    paddingBlock: 0,
    paddingInline: tokens.space2,
    borderWidth: 0,
    borderRadius: tokens.radiusMd,
    backgroundColor: "transparent",
    color: tokens.colorText,
    fontFamily: "inherit",
    textAlign: "start",
    cursor: { default: "pointer", ":disabled": "default" },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  mark: { position: "relative", display: "inline-flex", flexShrink: 0 },
  dot: {
    position: "absolute",
    right: "-1px",
    bottom: "-1px",
    width: "11px",
    height: "11px",
    boxSizing: "border-box",
    borderRadius: "50%",
    borderWidth: 2,
    borderStyle: "solid",
    borderColor: tokens.colorSurface,
  },
  dotHere: { backgroundColor: tokens.colorSuccess },
  dotAway: { backgroundColor: tokens.colorTextDisabled },
  words: { display: "grid", gap: "3px", minWidth: 0 },
  name: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeMd,
    fontWeight: 500,
    lineHeight: tokens.lineHeightTight,
  },
  detail: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightTight,
  },
  touch: {
    minHeight: { default: "unset", [breakpoints.coarse]: "44px" },
    minWidth: { default: "unset", [breakpoints.coarse]: "44px" },
  },
  following: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    minWidth: 0,
    height: { default: "36px", [breakpoints.coarse]: "46px" },
    boxSizing: "border-box",
    paddingInlineStart: tokens.space3,
    paddingInlineEnd: "3px",
    borderWidth: 1,
    borderStyle: "solid",
    borderRadius: tokens.radiusLg,
    backgroundColor: tokens.colorSurface,
    boxShadow: tokens.shadowNode,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
  },
  followingText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    maxWidth: "280px",
  },
  // The bar variant: inline in the project bar, no canvas-relative placement.
  bar: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    maxWidth: "40vw",
  },
  /* The canvas's edge in their colour says whose view this is. */
  frame: {
    position: "absolute",
    inset: 0,
    zIndex: layers.canvasChrome,
    boxSizing: "border-box",
    borderWidth: 2,
    borderStyle: "solid",
    pointerEvents: "none",
  },
});

function whatOf(
  person: PresencePerson,
  nodeName: PresenceCornerProps["nodeName"],
): string | null {
  const [first] = person.focusNodeIds;
  if (first === undefined) return null;
  if (person.focusNodeIds.length === 1) {
    const name = nodeName(first);
    if (name) return name;
  }
  return t("project.presence.doing.nodes", {
    count: person.focusNodeIds.length,
  });
}

/** Where a person is and what they are doing there, in a few words. */
export function presenceDetail(
  person: PresencePerson,
  {
    openGraphId,
    graphName,
    nodeName,
    viewTitle,
  }: Pick<
    PresenceCornerProps,
    "openGraphId" | "graphName" | "nodeName" | "viewTitle"
  >,
): string {
  // A shared View session says what it is viewing, by the saved View's title.
  if (person.viewSession != null) {
    const title = viewTitle?.(person.viewSession.view_id) ?? null;
    return title
      ? t("project.presence.view", { title })
      : t("project.presence.inspecting");
  }
  if (person.graphId === null) return t("project.presence.where.elsewhere");
  if (person.graphId !== openGraphId) {
    const graph = graphName(person.graphId);
    return graph
      ? t("project.presence.where.graph", { graph })
      : t("project.presence.where.elsewhere");
  }
  const what = whatOf(person, nodeName);
  if (what === null) return t("project.presence.where.here");
  switch (person.activity) {
    case "moving_nodes":
      return t("project.presence.doing.moving", { what });
    case "editing_node":
      return t("project.presence.doing.editing", { what });
    case "connecting":
      return t("project.presence.doing.connecting", { what });
    case null:
      return t("project.presence.doing.focused", { what });
  }
}

/**
 * Who else is here, in the canvas's top right corner: overlapping avatars that
 * open a list. A row goes to that person once; Follow keeps them in view until
 * the local person moves the canvas, presses Esc or stops it here.
 */
export function PresenceCorner({
  presence,
  openGraphId,
  graphName,
  nodeName,
  viewTitle,
  switchBlocked,
  compact = false,
  variant = "corner",
  onClearInspection = null,
  onTakeOver = null,
}: PresenceCornerProps) {
  const { people, following, jumpTo, follow, stop } = presence;
  const [open, setOpen] = React.useState(false);
  const clearInspection = onClearInspection ? (
    <Button type="button" size="sm" variant="soft" onClick={onClearInspection}>
      {t("project.presence.clearInspection")}
    </Button>
  ) : null;
  if (people.length === 0) return clearInspection;

  const places = { openGraphId, graphName, nodeName, viewTitle };
  const shown = compact ? SHOWN_COMPACT : SHOWN;
  const extra = people.length - shown;
  const act = (action: (person: PresencePerson) => void) => {
    return (person: PresencePerson) => {
      setOpen(false);
      action(person);
    };
  };
  // The bar variant floats on no canvas, so it draws no coloured frame; the
  // chip in it still carries the followed participant and the Take over.
  const takeover =
    variant === "bar" && onTakeOver && following ? onTakeOver : null;

  return (
    <>
      {following && variant === "corner" ? (
        <div
          aria-hidden="true"
          {...stylex.props(s.frame)}
          style={{ borderColor: following.color }}
        />
      ) : null}
      <div
        {...{ [PRESENCE_CONTROLS_ATTR]: "" }}
        {...(variant === "corner" ? fitClearanceProps : {})}
        {...stylex.props(variant === "bar" ? s.bar : s.corner)}
      >
        {clearInspection}
        {following ? (
          <FollowingChip
            person={following}
            places={places}
            switchBlocked={switchBlocked}
            onGoThere={() => jumpTo(following)}
            onStop={stop}
            onTakeOver={takeover}
          />
        ) : null}
        <Popover.Root open={open} onOpenChange={setOpen}>
          <Popover.Trigger
            aria-label={t("project.presence.open", {
              count: people.length,
              names: formatList(people.map(presenceInlineLabel)),
            })}
            {...stylex.props(s.stack)}
          >
            <span {...stylex.props(s.marks)}>
              {people.slice(0, shown).map((person) => (
                <ParticipantAvatar key={person.key} person={person} stacked />
              ))}
              {extra > 0 ? (
                <MoreAvatar>
                  {t("project.presence.more", { count: extra })}
                </MoreAvatar>
              ) : null}
            </span>
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner
              side="bottom"
              align="end"
              sideOffset={6}
              collisionPadding={12}
              {...stylex.props(s.positioner)}
            >
              <Popover.Popup
                {...stylex.props(overlay.popup, s.list)}
                onKeyDown={(event) => {
                  // React carries the keys of a portal up to the canvas, where
                  // Delete and F act on its selection. Esc still closes this.
                  if (event.key !== "Escape") event.stopPropagation();
                }}
              >
                <Popover.Title {...stylex.props(s.title)}>
                  {t("project.presence.list.title")}
                </Popover.Title>
                <ul {...stylex.props(s.rows)}>
                  {people.map((person) => (
                    <PersonRow
                      key={person.key}
                      person={person}
                      places={places}
                      switchBlocked={switchBlocked}
                      followed={following?.key === person.key}
                      onJump={act(jumpTo)}
                      onFollow={act(follow)}
                      onStop={act(stop)}
                    />
                  ))}
                </ul>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </div>
    </>
  );
}

type Places = Pick<
  PresenceCornerProps,
  "openGraphId" | "graphName" | "nodeName" | "viewTitle"
>;

/** Another Graph that can be named is one that can be opened. */
function canReach(
  person: PresencePerson,
  { openGraphId, graphName }: Places,
  switchBlocked: string | null,
): boolean {
  if (person.graphId === null) return false;
  if (person.graphId === openGraphId) return true;
  return switchBlocked === null && graphName(person.graphId) !== null;
}

function PersonRow({
  person,
  places,
  switchBlocked,
  followed,
  onJump,
  onFollow,
  onStop,
}: {
  person: PresencePerson;
  places: Places;
  switchBlocked: string | null;
  followed: boolean;
  onJump: (person: PresencePerson) => void;
  onFollow: (person: PresencePerson) => void;
  onStop: (person: PresencePerson) => void;
}) {
  const name = presenceLabel(person);
  const here = person.graphId === places.openGraphId;
  const reachable = canReach(person, places, switchBlocked);
  // A shared View session is a place to go even with no focus or cursor.
  const hasPlace =
    person.focusNodeIds.length > 0 ||
    person.hasCursor ||
    person.viewSession != null;
  const blocked =
    !here && person.graphId !== null ? (switchBlocked ?? undefined) : undefined;
  return (
    <li {...stylex.props(s.row)}>
      <button
        type="button"
        disabled={!reachable || (here && !hasPlace)}
        title={blocked}
        {...stylex.props(s.jump)}
        onClick={() => onJump(person)}
      >
        <span {...stylex.props(s.mark)}>
          <ParticipantAvatar person={person} />
          <span
            aria-hidden="true"
            {...stylex.props(s.dot, here ? s.dotHere : s.dotAway)}
          />
        </span>
        <span {...stylex.props(s.words)}>
          <span {...stylex.props(s.name)}>{name}</span>
          <span {...stylex.props(s.detail)}>
            {presenceDetail(person, places)}
          </span>
        </span>
      </button>
      <Button
        type="button"
        size="sm"
        variant="ghost"
        pressed={followed}
        aria-label={t("project.presence.follow.person", {
          name: presenceInlineLabel(person),
        })}
        title={blocked}
        disabled={!followed && !reachable}
        xstyle={s.touch}
        onClick={() => (followed ? onStop(person) : onFollow(person))}
      >
        {followed
          ? t("project.presence.following")
          : t("project.presence.follow")}
      </Button>
    </li>
  );
}

function FollowingChip({
  person,
  places,
  switchBlocked,
  onGoThere,
  onStop,
  onTakeOver = null,
}: {
  person: PresencePerson;
  places: Places;
  switchBlocked: string | null;
  onGoThere: () => void;
  onStop: () => void;
  /** Set while following a shared View session: the chip offers Take over. */
  onTakeOver?: (() => void) | null;
}) {
  const name = presenceLabel(person);
  const inlineName = presenceInlineLabel(person);
  const away = person.graphId !== places.openGraphId;
  const graph =
    person.graphId === null ? null : places.graphName(person.graphId);
  let text = t("project.presence.following.person", { name: inlineName });
  if (away) {
    text = graph
      ? t("project.presence.following.away", { name, graph })
      : t("project.presence.following.awayNowhere", { name });
  }
  return (
    <div {...stylex.props(s.following)} style={{ borderColor: person.color }}>
      <span role="status" title={text} {...stylex.props(s.followingText)}>
        {text}
      </span>
      {away && graph ? (
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={switchBlocked !== null}
          title={switchBlocked ?? undefined}
          xstyle={s.touch}
          onClick={onGoThere}
        >
          {t("project.presence.following.goThere")}
        </Button>
      ) : null}
      {onTakeOver ? (
        <Button
          type="button"
          size="sm"
          variant="soft"
          xstyle={s.touch}
          onClick={onTakeOver}
        >
          {t("project.presence.takeover")}
        </Button>
      ) : null}
      <TooltipProvider>
        <IconButton
          size="sm"
          variant="ghost"
          label={t("project.presence.stop", { name: inlineName })}
          tooltip="kit"
          shortcut="Esc"
          xstyle={s.touch}
          onClick={onStop}
        >
          <X size={14} />
        </IconButton>
      </TooltipProvider>
    </div>
  );
}
