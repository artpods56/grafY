import type { NodeSpec } from "@/lib/api/contract";
import { schemaFields, type ConnectedInputPortMap } from "./config-schema";

/** A virtual raster may still be a full scan. Only the Stage knows the actual bounds. */
export function operatorFields(
  spec: NodeSpec | undefined,
  ports?: ConnectedInputPortMap,
) {
  const fields = schemaFields(spec?.config_schema);
  if (
    spec?.operator_id !== "image.select_tiff_window" ||
    spec.operator_version !== 1 ||
    ports?.tiff?.artifactTypeKey !== "image.virtual_raster@1"
  )
    return fields;
  return fields.map((field) =>
    field.name === "scope"
      ? {
          ...field,
          title: "Scan area (input area takes precedence)",
          enumLabels: {
            ...field.enumLabels,
            "Whole TIFF page": "Whole area",
          },
        }
      : field,
  );
}
