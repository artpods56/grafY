"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, Ellipsis } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";

import {
  CELL_CANVAS_SELECTOR,
  fitClearanceProps,
} from "../canvas-host/canvas-dom-contract";
import { formatShortcut } from "../commands/keymap";
import { commandSpec, type CommandId } from "../commands/registry";
import {
  useMacPlatform,
  type WorkbenchCommands,
} from "../commands/useWorkbenchCommands";
import { toolbarStyles as s } from "./toolbar.styles";

/** Below this canvas width only the first two selection commands keep labels. */
export const DOCK_LABEL_WIDTH = 760;

const NOTE_MENU: readonly CommandId[] = [
  "canvas.addNote",
  "canvas.addRectangle",
  "canvas.addEllipse",
  "canvas.writeValue",
];

/** The commands that keep their label at every width (§F11: Delete is never icon-only). */
const ALWAYS_LABELLED = new Set<CommandId>(["canvas.delete"]);

export interface CanvasDockProps {
  commands: WorkbenchCommands;
  /** The Hand tool is on: its button reads as pressed and turns it off. */
  handTool: boolean;
  /** The picker is open: Add step reads as pressed. */
  pickerOpen: boolean;
  /** The Layout settings popover's anchor, for its outside-click check. */
  cleanupWrapRef: React.Ref<HTMLDivElement>;
  /** The Layout settings popover, when an Operator opened it. */
  cleanupPopover?: React.ReactNode;
}

/**
 * The bottom dock (`aside "Canvas actions"`, §4 F11). It leads with the Hand
 * tool. With nothing held it then adds and arranges: Add step · Add files ·
 * Note ▾ · Tidy up. With a selection it shows that selection's commands from
 * the registry (§6.3), then ⋯ for the rest and ✕ to let go.
 */
export function CanvasDock({
  commands,
  handTool,
  pickerOpen,
  cleanupWrapRef,
  cleanupPopover,
}: CanvasDockProps) {
  const asideRef = React.useRef<HTMLElement | null>(null);
  const narrow = useNarrowCanvas(asideRef);
  const mac = useMacPlatform();

  const { states, layout } = commands;
  const holding = layout.primary.length > 0 || layout.more.length > 0;

  const nextStep: CommandId | null = states["canvas.addNextStep"].visible
    ? "canvas.addNextStep"
    : null;
  const primary = layout.primary.filter((id) => id !== nextStep);
  const more = layout.more.filter((id) => id !== nextStep);
  const sectionIds = nextStep ? [nextStep, ...primary] : primary;

  return (
    <TooltipProvider>
      <aside
        ref={asideRef}
        aria-label={t("canvas.actions")}
        {...fitClearanceProps}
        {...stylex.props(s.toolDock)}
      >
        <DockCommand
          id="canvas.handTool"
          runId={handTool ? "canvas.selectTool" : undefined}
          hint={t("canvas.handTool.hint")}
          commands={commands}
          mac={mac}
          labelled={false}
          pressed={handTool}
        />
        <span aria-hidden="true" {...stylex.props(s.railDivider)} />
        {holding ? (
          <>
            <span {...stylex.props(s.selectionLabel)}>
              {t("selection.count", {
                count:
                  commands.context.selection.cardCount ||
                  commands.context.selection.pipeCount,
              })}
            </span>
            <span aria-hidden="true" {...stylex.props(s.railDivider)} />
            {sectionIds.map((id, index) => (
              <DockCommand
                key={id}
                id={id}
                commands={commands}
                mac={mac}
                labelled={!narrow || index < 2 || ALWAYS_LABELLED.has(id)}
              />
            ))}
            {more.length > 0 ? (
              <MoreMenu ids={more} commands={commands} />
            ) : null}
            <DockCommand
              id="canvas.clearSelection"
              commands={commands}
              mac={mac}
              labelled={false}
            />
          </>
        ) : (
          <>
            <DockCommand
              id="canvas.addStep"
              commands={commands}
              mac={mac}
              labelled
              pressed={pickerOpen}
            />
            <DockCommand
              id="canvas.addFiles"
              commands={commands}
              mac={mac}
              labelled
            />
            <NoteMenu commands={commands} />
            <span aria-hidden="true" {...stylex.props(s.railDivider)} />
            <DockCommand
              id="canvas.tidyUp"
              commands={commands}
              mac={mac}
              labelled
            />
          </>
        )}
        <div ref={cleanupWrapRef} {...stylex.props(s.shapesMenuWrap)}>
          {cleanupPopover}
        </div>
      </aside>
    </TooltipProvider>
  );
}

/**
 * One command as a dock button: icon and label, or icon with a tooltip. A
 * toggle names its own command but runs `runId` while pressed.
 */
function DockCommand({
  id,
  runId = id,
  hint,
  commands,
  mac,
  labelled,
  pressed,
}: {
  id: CommandId;
  runId?: CommandId;
  /** Tooltip text in place of the label. */
  hint?: string;
  commands: WorkbenchCommands;
  mac: boolean;
  labelled: boolean;
  pressed?: boolean;
}) {
  const state = commands.states[id];
  if (!state.visible) return null;
  const spec = commandSpec(id);
  const Icon = spec.icon;
  const label = commands.label(id);
  const reason = commands.reason(id);
  const shortcut =
    spec.shortcut && spec.surfaces.includes("kbd")
      ? formatShortcut(spec.shortcut, mac)
      : undefined;
  const xstyle = [
    s.dockTouch,
    spec.danger ? s.dockDangerButton : s.dockButton,
    pressed && s.dockButtonActive,
  ];
  const onClick = (event: React.MouseEvent<HTMLButtonElement>) =>
    commands.run(runId, { source: event.currentTarget });

  const button = labelled ? (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      pressed={pressed}
      disabled={!state.enabled}
      xstyle={[...xstyle, !state.enabled && s.disabledInTooltip]}
      onClick={onClick}
    >
      <Icon size={14} aria-hidden="true" />
      {label}
    </Button>
  ) : (
    <IconButton
      size="lg"
      variant="ghost"
      label={label}
      title={null}
      pressed={pressed}
      disabled={!state.enabled}
      xstyle={[...xstyle, !state.enabled && s.disabledInTooltip]}
      onClick={onClick}
    >
      <Icon size={14} />
    </IconButton>
  );

  // A disabled button gets no pointer events, so the tooltip that says why
  // sits on a wrapper (§6.1 rule 3).
  return (
    <Tooltip
      label={reason ?? hint ?? label}
      shortcut={reason ? undefined : shortcut}
    >
      {state.enabled ? (
        button
      ) : (
        <span tabIndex={0} {...stylex.props(s.disabledWrap)}>
          {button}
        </span>
      )}
    </Tooltip>
  );
}

function CommandMenuItem({
  id,
  commands,
}: {
  id: CommandId;
  commands: WorkbenchCommands;
}) {
  const state = commands.states[id];
  if (!state.visible) return null;
  const spec = commandSpec(id);
  const Icon = spec.icon;
  return (
    <MenuItem
      icon={<Icon size={13} />}
      danger={spec.danger}
      disabled={!state.enabled}
      title={commands.reason(id)}
      onClick={() => commands.run(id)}
    >
      {commands.label(id)}
    </MenuItem>
  );
}

/** Note ▾: Note, Rectangle, Ellipse, Write text or a table…. */
function NoteMenu({ commands }: { commands: WorkbenchCommands }) {
  const enabled = NOTE_MENU.some((id) => commands.states[id].enabled);
  return (
    <Menu>
      <MenuTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!enabled}
            aria-label={t("canvas.noteMenu")}
            xstyle={[s.dockTouch, s.dockButton]}
          />
        }
      >
        {React.createElement(commandSpec("canvas.addNote").icon, {
          size: 14,
          "aria-hidden": true,
        })}
        {t("canvas.note")}
        <ChevronDown size={12} aria-hidden="true" />
      </MenuTrigger>
      <MenuContent side="top" align="start" sideOffset={8}>
        {NOTE_MENU.map((id, index) => (
          <React.Fragment key={id}>
            {index === NOTE_MENU.length - 1 ? <MenuSeparator /> : null}
            <CommandMenuItem id={id} commands={commands} />
          </React.Fragment>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** ⋯: the selection's other commands. */
function MoreMenu({
  ids,
  commands,
}: {
  ids: readonly CommandId[];
  commands: WorkbenchCommands;
}) {
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton
            size="lg"
            variant="ghost"
            label={t("selection.more")}
            tooltip="kit"
            xstyle={[s.dockTouch, s.dockButton]}
          />
        }
      >
        <Ellipsis size={14} />
      </MenuTrigger>
      <MenuContent side="top" align="end" sideOffset={8}>
        {ids.map((id) => (
          <React.Fragment key={id}>
            {id === "canvas.delete" ? <MenuSeparator /> : null}
            <CommandMenuItem id={id} commands={commands} />
          </React.Fragment>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** Whether the canvas the dock sits on is narrower than `DOCK_LABEL_WIDTH`. */
function useNarrowCanvas(ref: React.RefObject<HTMLElement | null>): boolean {
  const [narrow, setNarrow] = React.useState(false);
  React.useEffect(() => {
    // The chrome wrapper has no box (`display: contents`): measure the canvas.
    const canvas =
      ref.current?.closest(CELL_CANVAS_SELECTOR) ??
      ref.current?.parentElement?.parentElement;
    if (!canvas || typeof ResizeObserver === "undefined") return;
    const measure = () =>
      setNarrow(canvas.getBoundingClientRect().width < DOCK_LABEL_WIDTH);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [ref]);
  return narrow;
}
