import type { NodeSpec } from "@/lib/api/contract";
import { schemaFields, type ConnectedInputPortMap } from "./config-schema";

/** A window fixes the page. Keep the saved enum value stable across rewiring. */
export function operatorFields(
  spec: NodeSpec | undefined,
  ports?: ConnectedInputPortMap,
) {
  const fields = schemaFields(spec?.config_schema);
  if (
    spec?.operator_id !== "image.select_tiff_window" ||
    spec.operator_version !== 1 ||
    ports?.tiff?.artifactTypeKey !== "image.tiff_window@1"
  )
    return fields;
  return fields
    .filter((field) => field.name !== "page")
    .map((field) =>
      field.name === "scope"
        ? {
            ...field,
            title: "Scan area (page from input)",
            enumLabels: {
              ...field.enumLabels,
              "Whole TIFF page": "Whole area",
            },
          }
        : field,
    );
}
