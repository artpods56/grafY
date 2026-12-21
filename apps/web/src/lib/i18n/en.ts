import { area } from "./en/area";
import type { Catalog } from "./catalog";
import { common } from "./en/common";
import { errors } from "./en/errors";
import { files } from "./en/files";
import { review } from "./en/review";
import { run } from "./en/run";
import { shell } from "./en/shell";
import { steps } from "./en/steps";
import { workspace } from "./en/workspace";

/**
 * Every area file, by name. Each slice adds its keys to its own area file, so
 * parallel work never appends to one file; `catalog.test.ts` fails when two
 * files define the same key (the spread below would let the later one win).
 */
export const enAreas = {
  area,
  common,
  errors,
  shell,
  run,
  steps,
  files,
  review,
  workspace,
} as const;

/** The English catalog: every shell string. */
export const en = {
  ...area,
  ...common,
  ...errors,
  ...shell,
  ...run,
  ...steps,
  ...files,
  ...review,
  ...workspace,
} as const satisfies Catalog;
