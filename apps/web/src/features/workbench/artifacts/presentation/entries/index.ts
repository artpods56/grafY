import { EVAL_RESULT_ENTRY, EVAL_SUMMARY_ENTRY } from "./eval-entry";
import { FILE_FALLBACK_ENTRY } from "./file-entry";
import { HTML_PAGE_ENTRY } from "./html-page-entry";
import { IMAGE_ENTRY } from "./image-entry";
import { MAP_ENTRY } from "./map-entry";
import { SCHEMA_ENTRY } from "./schema-entry";
import { TABLE_ENTRY } from "./table-entry";
import { TEXT_ENTRY } from "./text-entry";
import { TIFF_ENTRY, TIFF_WINDOW_ENTRY, TIFF_TEXT_ENTRY } from "./tiff-entry";

export { FILE_FALLBACK_ENTRY };

/** Every presentation, including the file fallback the registry also receives. */
export const DEFAULT_PRESENTATION_ENTRIES = [
  IMAGE_ENTRY,
  TIFF_ENTRY,
  TIFF_WINDOW_ENTRY,
  TIFF_TEXT_ENTRY,
  TABLE_ENTRY,
  MAP_ENTRY,
  TEXT_ENTRY,
  SCHEMA_ENTRY,
  HTML_PAGE_ENTRY,
  EVAL_SUMMARY_ENTRY,
  EVAL_RESULT_ENTRY,
  FILE_FALLBACK_ENTRY,
] as const;
