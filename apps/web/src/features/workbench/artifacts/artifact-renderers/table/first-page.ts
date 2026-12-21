import type { TablePage, TableSchema } from "@/lib/api";
import {
  getArtifactTablePage,
  type TableQueryInput,
} from "@/lib/api/artifacts";

import { resetColumns } from "./column-order";

/**
 * What a table shows before anyone touches it, under the cache keys the
 * renderer reads: a canvas card's preview is loaded ahead of its renderer,
 * which then finds the schema and the first page and asks for nothing.
 */

export const DEFAULT_TABLE_PAGE_SIZE = 50;

/** How much of each value a page asks for; an opened cell reads it whole. */
export const TABLE_CELL_PREVIEW_CHARACTERS = 256;

export function tableSchemaKey(workspaceId: string, artifactId: string) {
  return ["table-artifact-schema", workspaceId, artifactId] as const;
}

export function tableQuerySignature(
  query: Pick<TableQueryInput, "filter_groups" | "highlight_groups"> &
    Record<string, unknown>,
): string {
  return JSON.stringify(query);
}

export function tablePageKey(page: {
  readonly workspaceId: string;
  readonly artifactId: string;
  readonly offset: number;
  readonly pageSize: number;
  readonly columnIds: readonly string[];
  /** Whether the page goes through the query route. */
  readonly queried: boolean;
  /** Its filters and highlights, as `tableQuerySignature` writes them. */
  readonly signature: string;
}) {
  return [
    page.queried ? "table-artifact-query" : "table-artifact-page",
    page.workspaceId,
    page.artifactId,
    page.offset,
    page.pageSize,
    page.columnIds.join("\u0000"),
    page.signature,
  ] as const;
}

/** The key and the request of the page an untouched table opens on. */
export function firstTablePage(
  workspaceId: string,
  artifactId: string,
  schema: TableSchema,
) {
  const columnIds = resetColumns(schema.columns).visibleIds;
  return {
    key: tablePageKey({
      workspaceId,
      artifactId,
      offset: 0,
      pageSize: DEFAULT_TABLE_PAGE_SIZE,
      columnIds,
      queried: false,
      signature: tableQuerySignature({
        filter_groups: [],
        highlight_groups: [],
      }),
    }),
    fetch: (signal: AbortSignal): Promise<TablePage> =>
      getArtifactTablePage(
        workspaceId,
        artifactId,
        0,
        DEFAULT_TABLE_PAGE_SIZE,
        columnIds,
        TABLE_CELL_PREVIEW_CHARACTERS,
        signal,
      ),
  };
}
