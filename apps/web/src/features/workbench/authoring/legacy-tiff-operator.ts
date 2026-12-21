import type { NodeSpec } from "@/lib/api/contract";

/** Only the first two retired operators store an editable rectangle in config. */
export function legacyTiffAreaSource(
  spec: Pick<NodeSpec, "operator_id" | "operator_version"> | undefined,
) {
  if (spec?.operator_version !== 1) return null;
  switch (spec.operator_id) {
    case "ocr.detect_tiff_text":
    case "ocr.split_tiff_windows":
      return "config";
    case "ocr.detect_tiff_text_in_windows":
      return "windows";
    default:
      return null;
  }
}
