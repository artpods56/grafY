"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Bookmark, MoreHorizontal, Plus } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { RenameDialog } from "../../dialogs/RenameDialog";
import { ProjectDataGroup } from "./ProjectDataGroup";
import type { FilesPanelContext } from "../panel-module";
import { ProjectDataRow } from "./ProjectDataRow";
import type { FilesSection, ResultChoice } from "./project-files-model";

const s = stylex.create({
  hint: {
    margin: 0,
    paddingInline: tokens.space3,
    paddingBlock: tokens.space2,
    fontSize: tokens.fontSizeSm,
    lineHeight: "18px",
    color: tokens.colorMuted,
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
  filtering,
  onShowUse,
  onNameResult,
}: {
  readonly section: FilesSection;
  readonly filtering: boolean;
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
    <ProjectDataGroup
      kind="results"
      count={results.length}
      filtering={filtering}
      action={
        onNameResult ? (
          <NameResult choices={nameable} onChoose={setSelected} />
        ) : null
      }
    >
      {!results.length ? (
        <p {...stylex.props(s.hint)}>{t("files.result.hint")}</p>
      ) : null}
      {results.map(({ cardId, name, origin, producer }) => (
        <ProjectDataRow
          key={cardId}
          name={name}
          leading={<Bookmark size={16} aria-hidden="true" />}
          revealLabel={t("files.result.show", { name })}
          onShow={() => onShowUse({ graphId, cardId, nodeId: null })}
          step={{
            relation: "result",
            title: origin,
            label: t("files.result.source", { step: producer.step }),
            chip: producer,
            onClick: () =>
              onShowUse({ graphId, cardId: null, nodeId: producer.nodeId }),
          }}
          menu={
            onNameResult ? (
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
            ) : null
          }
        />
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
    </ProjectDataGroup>
  );
}
