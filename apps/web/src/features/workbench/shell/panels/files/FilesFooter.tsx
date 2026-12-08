"use client";

import { t } from "@/lib/i18n";

import { PanelFooter } from "../flow/PanelFooter";

/**
 * The foot of *In this project* (§9.1 States): the upload's progress while one
 * runs, "No connection" while offline, else how many files the Project uses.
 */
export function FilesFooter({
  count,
  uploading,
  offline,
}: {
  readonly count: number;
  readonly uploading: string | null;
  readonly offline: boolean;
}) {
  return (
    <PanelFooter
      dataAttr="data-files-footer"
      warning={offline}
      left={
        offline
          ? t("files.offline")
          : (uploading ?? t("files.count", { count }))
      }
    />
  );
}
