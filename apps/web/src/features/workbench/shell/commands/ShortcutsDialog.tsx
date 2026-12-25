"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Kbd } from "@/components/ui/kbd";
import { t, type MessageKey } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { formatShortcut } from "./keymap";
import { COMMANDS, type CommandId } from "./registry";
import type { CommandGroup, Shortcut } from "./types";
import { commandLabel, useMacPlatform } from "./useWorkbenchCommands";

const GROUPS: readonly { group: CommandGroup; titleKey: MessageKey }[] = [
  { group: "canvas", titleKey: "help.group.canvas" },
  { group: "selection", titleKey: "help.group.selection" },
  { group: "run", titleKey: "help.group.run" },
  { group: "graph", titleKey: "help.group.graph" },
  { group: "panels", titleKey: "help.group.panels" },
  { group: "review", titleKey: "help.group.review" },
  { group: "help", titleKey: "help.group.help" },
];

function shortcutKeys(shortcut: Shortcut, mac: boolean) {
  const keys = new Set([formatShortcut(shortcut, mac)]);
  for (const key of shortcut.alsoKeys ?? [])
    keys.add(formatShortcut({ ...shortcut, key }, mac));
  return Array.from(keys).join(" / ");
}

/**
 * The rows the dialog lists, by group: every registry command with a shortcut.
 * A saved Project has nothing to save by hand, so it lists no `project.save`.
 */
export function shortcutRows(
  mac: boolean,
  projectSaved = false,
): readonly {
  group: CommandGroup;
  titleKey: MessageKey;
  rows: readonly { id: CommandId | "findViews"; label: string; keys: string }[];
}[] {
  return GROUPS.map(({ group, titleKey }) => ({
    group,
    titleKey,
    rows: [
      ...(group === "review"
        ? [
            {
              id: "findViews" as const,
              label: t("mode.views.find"),
              keys: formatShortcut({ key: "k", mod: true }, mac),
            },
          ]
        : []),
      ...COMMANDS.flatMap((spec) =>
        spec.group === group &&
        spec.shortcut &&
        !(projectSaved && spec.id === "project.save")
          ? [
              {
                id: spec.id,
                label: commandLabel(spec.id),
                keys: shortcutKeys(spec.shortcut, mac),
              },
            ]
          : [],
      ),
    ],
  })).filter((section) => section.rows.length > 0);
}

/**
 * What the pointer does on the canvas. These are gestures, not commands, so
 * the registry does not hold them; the dialog lists them after Canvas.
 */
export function gestureRows(
  mac: boolean,
): readonly { id: string; label: string; keys: string }[] {
  const shift = mac ? "⇧" : t("help.key.shift");
  const mod = mac ? "⌘" : t("help.key.ctrl");
  return [
    {
      id: "select",
      label: t("help.gesture.select"),
      keys: t("help.gesture.select.keys"),
    },
    {
      id: "addArea",
      label: t("help.gesture.addArea"),
      keys: t("help.gesture.addArea.keys", { shift }),
    },
    {
      id: "pan",
      label: t("help.gesture.pan"),
      keys: t("help.gesture.pan.keys"),
    },
    {
      id: "zoom",
      label: t("help.gesture.zoom"),
      keys: t("help.gesture.zoom.keys", { mod }),
    },
  ];
}

/** The keyboard shortcuts, generated from the registry (§6.1 rule 2). */
export function ShortcutsDialog({
  open,
  onOpenChange,
  projectSaved = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectSaved?: boolean;
}) {
  const mac = useMacPlatform();
  const sections = shortcutRows(mac, projectSaved).flatMap((section) =>
    section.group === "canvas"
      ? [
          section,
          {
            group: "pointer",
            titleKey: "help.group.pointer" as MessageKey,
            rows: gestureRows(mac),
          },
        ]
      : [section],
  );
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent size="form">
        <DialogHeader>
          <DialogTitle>{t("help.shortcuts")}</DialogTitle>
          <DialogDescription>{t("help.noUndo")}</DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div {...stylex.props(s.sections)}>
            {sections.map((section) => (
              <section key={section.group} {...stylex.props(s.section)}>
                <h3 {...stylex.props(s.heading)}>
                  {t(section.titleKey as "help.group.canvas")}
                </h3>
                <dl {...stylex.props(s.list)}>
                  {section.rows.map((row) => (
                    <div key={row.id} {...stylex.props(s.row)}>
                      <dt {...stylex.props(s.label)}>{row.label}</dt>
                      <dd {...stylex.props(s.keys)}>
                        <Kbd>{row.keys}</Kbd>
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}

const s = stylex.create({
  sections: {
    display: "grid",
    gap: tokens.space4,
  },
  section: {
    display: "grid",
    gap: tokens.space2,
  },
  heading: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  list: {
    display: "grid",
    gap: tokens.space1,
    margin: 0,
  },
  row: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space3,
    minHeight: "28px",
  },
  label: {
    margin: 0,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
  },
  keys: {
    margin: 0,
    flexShrink: 0,
  },
});
