"use client";

import { t } from "@/lib/i18n";

import { PanelFooter } from "../flow/PanelFooter";

/** Upload and connectivity feedback take precedence over the data count. */
export function FilesFooter({
  count,
  hasResults = false,
  uploading,
  offline,
}: {
  readonly count: number;
  readonly hasResults?: boolean;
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
          : (uploading ??
            (hasResults
              ? t("files.dataCount", { count })
              : t("files.count", { count })))
      }
    />
  );
}
