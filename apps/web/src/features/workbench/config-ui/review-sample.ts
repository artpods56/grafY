import { type TableSchema } from "@/lib/api";
import { getArtifactTablePage } from "@/lib/api/artifacts";

import type { ReviewSample } from "./table-columns";

/** A sample can rule out a key. Only the server can prove uniqueness. */
export async function loadReviewSample(
  workspaceId: string,
  artifactId: string,
  schema: TableSchema,
): Promise<ReviewSample | undefined> {
  // The page endpoint caps each axis at 100 and the preview at two million
  // characters. Keep one bounded request and room for a full 255-character ID.
  if (!schema.columns.length || schema.columns.length > 100) return undefined;
  const page = await getArtifactTablePage(
    workspaceId,
    artifactId,
    0,
    64,
    schema.columns.map((column) => column.id),
    255,
  ).catch(() => null);
  return page?.rows.map((row) =>
    Object.fromEntries(
      Object.entries(row).map(([id, cell]) => [
        id,
        cell.truncated ? null : cell.display,
      ]),
    ),
  );
}
