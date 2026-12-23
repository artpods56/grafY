import type { NodeSpec } from "@/lib/api/contract";
import { t } from "@/lib/i18n";
import { isSelectArea } from "../authoring/tiff-window-commands";
import {
  schemaFields,
  type ConnectedInputPortMap,
  type SchemaField,
} from "./config-schema";

export function operatorPortLabel(
  spec: NodeSpec | undefined,
  port: { direction: "input" | "output"; id: string },
) {
  return spec &&
    isSelectArea(spec) &&
    port.direction === "input" &&
    port.id === "tiff"
    ? t("area.scan")
    : undefined;
}
export function operatorFields(
  spec: NodeSpec | undefined,
  ports?: ConnectedInputPortMap,
  place: "card" | "pane" = "card",
): readonly SchemaField[] {
  const fields = schemaFields(spec?.config_schema);
  if (!spec || !isSelectArea(spec)) return fields;
  const labels: Record<string, [string, string?]> = {
    scope: [t("area.scope")],
    page: [t("area.pageField"), t("area.pageHelp")],
    col: [t("area.col"), t("area.leftHelp")],
    row: [t("area.row"), t("area.topHelp")],
    width: [t("area.width"), t("area.pixels")],
    height: [t("area.height"), t("area.pixels")],
  };
  return fields.map((field) => {
    const label = labels[field.name];
    if (!label) return field;
    const [title, description] = label;
    const result = { ...field, title, description, group: t("area.group") };
    if (place === "card") result.advanced = true;
    else delete result.advanced;
    if (field.name === "scope")
      result.enumLabels = {
        ...field.enumLabels,
        "Whole TIFF page":
          ports?.tiff?.artifactTypeKey === "image.virtual_raster@1"
            ? t("area.whole.area")
            : t("area.whole.page"),
      };
    return result;
  });
}
