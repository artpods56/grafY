import type { FailureCode } from "@/lib/api";
import { t } from "@/lib/i18n";

import type { SettingsSectionId } from "../../routes";

/**
 * A failure in words a person can act on (§7.4). Pure. Maps a structured
 * failure (`error_code` + `error_detail`, B1) to its sentence and its one
 * action. `read-failure.ts` prefers the code and falls back to
 * `legacy-failure-text.ts` only for failures recorded before codes were
 * (§16 S-5).
 */

/** The B1 codes, from the API contract. */
export type { FailureCode };

/** The command a failure's button runs. */
export type FailureAction =
  | "step.addKey"
  | "step.checkKey"
  | "step.pickEngine"
  | "step.show"
  | "run.retryFailed"
  | "run.again"
  | "run.tryAgain"
  | "app.feedback";

/**
 * The Settings section a failure's action opens over the Project, for the
 * actions that are a Settings deep link: Check key → `?settings=keys`.
 */
export function failureSettingsSection(
  action: FailureAction | null,
): SettingsSectionId | null {
  return action === "step.checkKey" ? "keys" : null;
}

export interface FailureDetail {
  readonly engine?: string;
  readonly keyLabel?: string;
  readonly input?: string;
  readonly field?: string;
  readonly file?: string;
  readonly type?: string;
  readonly message?: string;
  readonly reason?: string;
  readonly count?: number;
  readonly total?: number;
  /** The page number (1-based) of the first failed item. */
  readonly first?: number;
  /** Items tried before the abort rule stopped the step (B4b). */
  readonly attempted?: number;
  /** The engine card's id, when known (Add key binds it). */
  readonly engineNodeId?: string;
}

export interface FailureFacts {
  readonly code: FailureCode;
  readonly step: string;
  readonly detail?: FailureDetail;
}

export interface FailureCopy {
  readonly code: FailureCode;
  readonly sentence: string;
  readonly action: FailureAction | null;
  readonly actionLabel: string | null;
  readonly engineNodeId?: string;
  /**
   * What running again keeps, under the sentence where there is room (Steps):
   * "198 pages are done and won't be read again." The item memo (10b) keeps
   * every page that finished, so a retry reads only the failed and the
   * not-attempted ones. Absent when no page finished.
   */
  readonly note?: string;
}

const KNOWN = new Set<string>([
  "missing_key",
  "key_rejected",
  "missing_engine",
  "missing_input",
  "items_failed",
  "provider_unavailable",
  "invalid_setting",
  "conversion_failed",
  "step_reported",
  "interrupted",
  "internal",
]);

/** A server code read tolerantly: anything unknown is `internal`. */
export function failureCode(code: string | null | undefined): FailureCode {
  return code && KNOWN.has(code) ? (code as FailureCode) : "internal";
}

function action(
  id: FailureAction,
  label: string,
): Pick<FailureCopy, "action" | "actionLabel"> {
  return { action: id, actionLabel: label };
}

/** Names the ids a failure's detail carries. */
export interface FailureContext {
  /** The failed step's title, used when the detail names no step. */
  readonly step: string;
  /** The failed step's node id, when known. */
  readonly nodeId?: string;
  /** A node's title, for the ids a detail carries. */
  readonly titleOf?: (nodeId: string) => string | undefined;
  /** An input's title on a node, for the port names a detail carries. */
  readonly inputTitleOf?: (
    nodeId: string,
    portName: string,
  ) => string | undefined;
  /** The engines wired into the failed step: the first names a key failure. */
  readonly engines?: readonly { readonly id: string; readonly title: string }[];
}

/** A failure's JSON detail as the server sends it. */
export type ServerFailureDetail = Readonly<Record<string, unknown>>;

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== ""
    ? value.trim()
    : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function firstItem(items: unknown): Record<string, unknown> | undefined {
  if (!Array.isArray(items)) return undefined;
  const [item] = items as unknown[];
  return item !== null && typeof item === "object"
    ? (item as Record<string, unknown>)
    : undefined;
}

function firstItemIndex(items: unknown): number | undefined {
  return count(firstItem(items)?.index);
}

function firstItemMessage(items: unknown): string | undefined {
  return text(firstItem(items)?.message);
}

/**
 * A server failure (`error_code` + `error_detail`) as facts. Ids in the detail
 * become titles through `context`; an id nothing names never reaches the
 * sentence. Detail shapes (api-09): `missing_key {secret_name, node_id}`,
 * `key_rejected {provider, status, secret_name}`, `provider_unavailable
 * {provider, status}`, `missing_input` / `missing_engine {port}`,
 * `invalid_setting {field}`, `conversion_failed {artifact_type, item_index}`,
 * `step_reported {message}`; an engine's failure adds `provider_node_id`, and a
 * Run-level detail adds `step {graph_id, node_id, call_path}`.
 */
export function structuredFailureFacts(
  rawCode: string | null | undefined,
  rawDetail: ServerFailureDetail | null | undefined,
  context: FailureContext,
): FailureFacts {
  const code = failureCode(rawCode);
  const detail = rawDetail ?? {};
  const stepRef = detail.step;
  const stepNodeId =
    (stepRef !== null &&
      typeof stepRef === "object" &&
      text((stepRef as Record<string, unknown>).node_id)) ||
    context.nodeId;
  const step =
    (stepNodeId && stepNodeId !== context.nodeId
      ? context.titleOf?.(stepNodeId)
      : undefined) ?? context.step;
  const providerNodeId = text(detail.provider_node_id);
  // `missing_key`'s `node_id` names the node that holds the secret: the engine,
  // or the step itself when it reads its own key.
  const holderId =
    providerNodeId ??
    (code === "missing_key" || code === "key_rejected"
      ? text(detail.node_id)
      : undefined);
  const engineId =
    holderId && holderId !== stepNodeId ? holderId : context.engines?.[0]?.id;
  const engineTitle =
    (engineId
      ? (context.titleOf?.(engineId) ??
        context.engines?.find((engine) => engine.id === engineId)?.title)
      : undefined) ?? text(detail.provider);
  const engine = {
    ...(engineTitle ? { engine: engineTitle } : {}),
    ...(engineId ? { engineNodeId: engineId } : {}),
  };
  const port = text(detail.port);
  const portTitle = (nodeId: string | undefined) =>
    port ? ((nodeId && context.inputTitleOf?.(nodeId, port)) ?? port) : "";

  switch (code) {
    case "missing_key":
      return { code, step, detail: engine };
    case "key_rejected": {
      const keyLabel = text(detail.key_label);
      return {
        code,
        step,
        detail: { ...engine, ...(keyLabel ? { keyLabel } : {}) },
      };
    }
    case "provider_unavailable":
      return { code, step, detail: engine };
    case "missing_engine":
      return { code, step };
    case "missing_input":
      return { code, step, detail: { input: portTitle(stepNodeId) } };
    case "invalid_setting": {
      // An engine's setting is said against the engine.
      const owner = providerNodeId
        ? (context.titleOf?.(providerNodeId) ?? engineTitle ?? step)
        : step;
      return {
        code,
        step: owner,
        detail: {
          field: text(detail.field) ?? "",
          ...(providerNodeId ? { engineNodeId: providerNodeId } : {}),
        },
      };
    }
    case "items_failed": {
      // api-10a: `{items: [{index, code, message}], count, total, attempted,
      // first}`; a room frame carries the summary only. Indexes are 0-based.
      const failed = count(detail.count) ?? count(detail.failed);
      const total = count(detail.total);
      const firstIndex = count(detail.first) ?? firstItemIndex(detail.items);
      const attempted = count(detail.attempted);
      const reason =
        text(detail.reason) ??
        text(detail.message) ??
        (failed === 1 ? firstItemMessage(detail.items) : undefined);
      return {
        code,
        step,
        detail: {
          ...(failed !== undefined ? { count: failed } : {}),
          ...(total !== undefined ? { total } : {}),
          ...(firstIndex !== undefined ? { first: firstIndex + 1 } : {}),
          ...(attempted !== undefined ? { attempted } : {}),
          ...(reason ? { reason } : {}),
        },
      };
    }
    case "conversion_failed": {
      const type = text(detail.artifact_type);
      return {
        code,
        step,
        detail: { file: step, ...(type ? { type } : {}) },
      };
    }
    case "step_reported": {
      const message = text(detail.message);
      return message
        ? { code, step, detail: { message } }
        : { code: "internal", step };
    }
    case "interrupted":
    case "internal":
      return { code, step };
  }
}

export function failureCopy({
  code,
  step,
  detail = {},
}: FailureFacts): FailureCopy {
  const engine = detail.engine ?? t("failure.engineFallback");
  const extra = detail.engineNodeId
    ? { engineNodeId: detail.engineNodeId }
    : {};
  switch (code) {
    case "missing_key":
      return {
        code,
        sentence: t("failure.missingKey", { step, engine }),
        ...action("step.addKey", t("failure.action.addKey")),
        ...extra,
      };
    case "key_rejected":
      return {
        code,
        sentence: detail.keyLabel
          ? t("failure.keyRejected", { engine, key: detail.keyLabel })
          : t("failure.keyRejectedUnnamed", { engine }),
        ...action("step.checkKey", t("failure.action.checkKey")),
        ...extra,
      };
    case "missing_engine":
      return {
        code,
        sentence: t("failure.missingEngine", { step }),
        ...action("step.pickEngine", t("failure.action.pickEngine")),
      };
    case "missing_input":
      return {
        code,
        sentence: t("failure.missingInput", {
          step,
          input: detail.input ?? "",
        }),
        ...action("step.show", t("failure.action.showStep")),
      };
    case "items_failed": {
      const count = detail.count ?? 1;
      const total = detail.total ?? count;
      const first = detail.first ?? 1;
      const said =
        count === 1 && !detail.reason
          ? t("failure.itemsFailedPage", { step, first, total })
          : t("failure.itemsFailed", {
              count,
              step,
              first,
              total,
              reason: detail.reason ?? "",
            });
      const stopped =
        detail.attempted !== undefined && detail.attempted < total
          ? ` ${t("failure.itemsTried", { attempted: detail.attempted, total })}`
          : "";
      const done = Math.max(0, (detail.attempted ?? total) - count);
      return {
        code,
        sentence: `${said}${stopped}`,
        ...action("run.retryFailed", t("failure.action.retryFailed")),
        ...(done > 0 ? { note: t("failure.memoKept", { count: done }) } : {}),
      };
    }
    case "provider_unavailable":
      return {
        code,
        sentence: t("failure.providerUnavailable", { engine }),
        ...action("run.tryAgain", t("failure.action.tryAgain")),
      };
    case "invalid_setting":
      return {
        code,
        sentence: t("failure.invalidSetting", {
          step,
          field: detail.field ?? "",
        }),
        ...action("step.show", t("failure.action.showStep")),
        ...extra,
      };
    case "conversion_failed":
      return {
        code,
        sentence: t("failure.conversion", {
          file: detail.file ?? step,
          type: detail.type ?? "",
        }),
        ...action("step.show", t("failure.action.showFile")),
      };
    case "step_reported":
      return {
        code,
        sentence: t("failure.stepReported", {
          step,
          message: detail.message ?? "",
        }),
        ...action("step.show", t("failure.action.showStep")),
      };
    case "interrupted":
      return {
        code,
        sentence: t("failure.interruptedRun"),
        ...action("run.again", t("failure.action.runAgain")),
      };
    case "internal":
      return {
        code,
        sentence: t("failure.internal", { step }),
        ...action("app.feedback", t("failure.action.sendFeedback")),
      };
  }
}
