"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { MoreHorizontal, Plus } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { RenameDialog } from "../../dialogs/RenameDialog";
import { FlowMark } from "../flow/FlowMark";
import type { FilesPanelContext } from "../panel-module";
import { FILE_MARKS, shouldShowStateNote } from "./FileRow";
import type { FilesSection, ResultChoice } from "./project-files-model";

const s = stylex.create({
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: "24px",
    paddingInline: tokens.space3,
    gap: tokens.space2,
  },
  heading: {
    margin: 0,
    fontSize: "10px",
    fontWeight: 600,
    letterSpacing: "0.05em",
    textTransform: "uppercase",
    color: tokens.colorSubtle,
  },
  hint: {
    margin: 0,
    paddingInline: tokens.space3,
    paddingBlock: tokens.space2,
    fontSize: tokens.fontSizeSm,
    lineHeight: "18px",
    color: tokens.colorMuted,
  },
  row: {
    display: "flex",
    alignItems: "center",
    paddingInline: "8px 6px",
    borderBottomWidth: 1,
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    ":hover": { backgroundColor: tokens.colorHover },
  },
  reveal: {
    display: "flex",
    alignItems: "center",
    flex: 1,
    minWidth: 0,
    gap: tokens.space2,
    paddingInline: 0,
    paddingBlock: "6px",
    borderWidth: 0,
    backgroundColor: "transparent",
    color: tokens.colorMuted,
    font: "inherit",
    fontSize: tokens.fontSizeXs,
    textAlign: "start",
    cursor: "pointer",
  },
  copy: { minWidth: 0, display: "grid", gap: "3px" },
  clipped: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  name: {
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeSm,
    lineHeight: "18px",
    fontWeight: 600,
  },
});

function NameResult({
  choices,
  onChoose,
}: {
  readonly choices: readonly ResultChoice[];
  readonly onChoose: (id: string) => void;
}) {
  const [first] = choices;
  if (!first) return null;
  const label = (
    <>
      <Plus size={12} aria-hidden="true" />
      {t("files.result.name")}
    </>
  );
  if (choices.length === 1) {
    return (
      <Button
        variant="ghost"
        size="xs"
        xstyle={phoneTouch.on}
        onClick={() => onChoose(first.cardId)}
      >
        {label}
      </Button>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        render={<Button variant="ghost" size="xs" xstyle={phoneTouch.on} />}
      >
        {label}
      </MenuTrigger>
      <MenuContent align="end">
        {choices.map((choice) => (
          <MenuItem key={choice.cardId} onClick={() => onChoose(choice.cardId)}>
            {choice.origin}
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}

/** Choosing a result only edits the existing card title. Revealing one may switch definitions. */
export function ProjectResults({
  section,
  onShowUse,
  onNameResult,
}: {
  readonly section: FilesSection;
  readonly onShowUse: FilesPanelContext["onShowUse"];
  readonly onNameResult: FilesPanelContext["onNameResult"];
}) {
  const [selected, setSelected] = React.useState<string | null>(null);
  const { graphId, results, nameable } = section;
  if (!results.length && (!onNameResult || !nameable.length)) return null;
  const existing = results.find((result) => result.cardId === selected);
  const target =
    existing ?? nameable.find((choice) => choice.cardId === selected);
  return (
    <>
      <div {...stylex.props(s.header)}>
        <h3 {...stylex.props(s.heading)}>{t("files.section.results")}</h3>
        {onNameResult ? (
          <NameResult choices={nameable} onChoose={setSelected} />
        ) : null}
      </div>
      {!results.length ? (
        <p {...stylex.props(s.hint)}>{t("files.result.hint")}</p>
      ) : null}
      {results.map(({ cardId, name, origin, producer }) => (
        <div key={cardId} {...stylex.props(s.row)}>
          <button
            type="button"
            data-file-row-main=""
            aria-label={t("files.result.show", { name })}
            onClick={() => onShowUse({ graphId, cardId, nodeId: null })}
            {...stylex.props(s.reveal, phoneTouch.on)}
          >
            <FlowMark
              state={FILE_MARKS[producer.state]}
              label={producer.label}
            />
            <span {...stylex.props(s.copy)}>
              <span title={name} {...stylex.props(s.clipped, s.name)}>
                {name}
              </span>
              <span title={origin} {...stylex.props(s.clipped)}>
                {origin}
              </span>
            </span>
            {shouldShowStateNote(producer) ? (
              <span>{producer.label}</span>
            ) : null}
          </button>
          {onNameResult ? (
            <Menu>
              <MenuTrigger
                render={
                  <IconButton
                    label={t("files.row.menu", { file: name })}
                    size="xs"
                    xstyle={phoneTouch.square}
                  />
                }
              >
                <MoreHorizontal size={14} />
              </MenuTrigger>
              <MenuContent align="end">
                <MenuItem onClick={() => setSelected(cardId)}>
                  {t("files.action.rename")}
                </MenuItem>
                <MenuItem onClick={() => onNameResult(cardId, null)}>
                  {t("files.result.clear")}
                </MenuItem>
              </MenuContent>
            </Menu>
          ) : null}
        </div>
      ))}
      {onNameResult && target ? (
        <RenameDialog
          open
          title={
            existing
              ? t("files.rename.title", { file: existing.name })
              : t("files.result.name")
          }
          initialName={existing?.name ?? target.origin}
          label={t("files.result.field")}
          submitLabel={
            existing ? t("files.rename.save") : t("files.action.add")
          }
          acceptUnchanged={!existing}
          onRename={(name) => onNameResult(target.cardId, name)}
          onOpenChange={(open) => {
            if (!open) setSelected(null);
          }}
        />
      ) : null}
    </>
  );
}
