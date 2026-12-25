"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, Ellipsis, LayoutGrid } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tooltip, TooltipProvider } from "@/components/ui/tooltip";
import { t } from "@/lib/i18n";

import { CLEANUP_LAYOUTS } from "../CanvasCleanupPopover";
import {
  chooseCleanupLayout,
  useCleanupLayout,
} from "../canvas-host/useCanvasCleanup";
import { fitClearanceProps } from "../canvas-host/canvas-dom-contract";
import { formatShortcut } from "../commands/keymap";
import { commandSpec, type CommandId } from "../commands/registry";
import {
  useMacPlatform,
  type WorkbenchCommands,
} from "../commands/useWorkbenchCommands";
import { selectionBarLayout } from "./selection-actions";
import { toolbarStyles as s } from "./toolbar.styles";

const NOTE_MENU: readonly CommandId[] = [
  "canvas.addNote",
  "canvas.addSection",
  "canvas.writeValue",
];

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

/** Add and arrange on an empty canvas, or act on the current selection. */
export function CanvasDock({
  commands,
  handTool,
  pickerOpen,
  cleanupWrapRef,
  cleanupPopover,
}: CanvasDockProps) {
  const mac = useMacPlatform();
  const { count, primary, more } = selectionBarLayout(commands);
  const holding = commands.states["canvas.clearSelection"].visible;
  return (
    <TooltipProvider>
      <aside
        aria-label={t("canvas.actions")}
        {...fitClearanceProps}
        {...stylex.props(s.toolDock)}
      >
        {!holding || handTool ? (
          <>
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
          </>
        ) : null}
        {holding ? (
          <>
            {count > 1 ? (
              <span {...stylex.props(s.selectionLabel)}>
                {t("selection.count", { count })}
              </span>
            ) : null}
            {primary.map((id) => (
              <DockCommand
                key={id}
                id={id}
                commands={commands}
                mac={mac}
                labelled={id !== "canvas.openLarge"}
              />
            ))}
            <MoreMenu
              ids={more}
              commands={commands}
              handTool={handTool}
              mac={mac}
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
            <DockCommand
              id="canvas.addGisLayer"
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
        {commands.states["canvas.tidyUp"].visible ? (
          <LayoutMenu commands={commands} />
        ) : null}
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
  const shortcut = spec.shortcut
    ? formatShortcut(spec.shortcut, mac)
    : undefined;
  const xstyle = [s.dockTouch, s.dockButton, pressed && s.dockButtonActive];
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
  mac,
}: {
  id: CommandId;
  commands: WorkbenchCommands;
  mac?: boolean;
}) {
  const state = commands.states[id];
  if (!state.visible) return null;
  const spec = commandSpec(id);
  const Icon = spec.icon;
  const label = commands.label(id);
  const shortcut =
    mac !== undefined && spec.shortcut
      ? formatShortcut(spec.shortcut, mac)
      : null;
  return (
    <MenuItem
      icon={<Icon size={13} />}
      danger={spec.danger}
      hint={
        shortcut && shortcut !== label ? (
          <span aria-hidden="true">{shortcut}</span>
        ) : undefined
      }
      disabled={!state.enabled}
      title={commands.reason(id)}
      onClick={() => commands.run(id)}
    >
      {label}
    </MenuItem>
  );
}

/** Quick layout choices stay available even when developer tools are hidden. */
function LayoutMenu({ commands }: { commands: WorkbenchCommands }) {
  const algorithm = useCleanupLayout();
  return (
    <Menu>
      <MenuTrigger
        render={
          <IconButton
            size="sm"
            variant="ghost"
            label={t("canvas.tidyUp.choose")}
            disabled={!commands.states["canvas.tidyUp"].enabled}
            xstyle={[s.dockTouch, s.dockButton]}
          />
        }
      >
        {commands.context.selection.cardCount > 1 ? (
          <LayoutGrid size={14} aria-hidden="true" />
        ) : (
          <ChevronDown size={14} aria-hidden="true" />
        )}
      </MenuTrigger>
      <MenuContent side="top" align="end" sideOffset={8}>
        <MenuRadioGroup value={algorithm}>
          {CLEANUP_LAYOUTS.map((layout) => (
            <MenuRadioItem
              closeOnClick
              key={layout.value}
              value={layout.value}
              detail={layout.help}
              onClick={() => {
                chooseCleanupLayout(layout.value);
                commands.run("canvas.tidyUp");
              }}
            >
              {layout.label}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {commands.states["dev.layoutSettings"].visible ? (
          <>
            <MenuSeparator />
            <CommandMenuItem id="dev.layoutSettings" commands={commands} />
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}

/** Note ▾: Note, Section, Write text or a table…. */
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
  handTool,
  mac,
}: {
  ids: readonly CommandId[];
  commands: WorkbenchCommands;
  handTool: boolean;
  mac: boolean;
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
        {ids
          .filter((id) => id !== "canvas.delete")
          .map((id) => (
            <CommandMenuItem key={id} id={id} commands={commands} mac={mac} />
          ))}
        {ids.some((id) => id !== "canvas.delete") ? <MenuSeparator /> : null}
        {!handTool ? (
          <CommandMenuItem id="canvas.handTool" commands={commands} mac={mac} />
        ) : null}
        <CommandMenuItem
          id="canvas.clearSelection"
          commands={commands}
          mac={mac}
        />
        {ids.includes("canvas.delete") ? (
          <>
            <MenuSeparator />
            <CommandMenuItem id="canvas.delete" commands={commands} mac={mac} />
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}
