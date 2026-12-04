import { t } from "@/lib/i18n";

/**
 * A failure in words a person can act on (§7.4). Pure. Maps a structured
 * failure (`error_code` + `error_detail`, B1) to its sentence and its one
 * action; until B1 ships, `legacy-failure-text.ts` reads today's messages into
 * the same shape.
 */

export type FailureCode =
  | "missing_key"
  | "key_rejected"
  | "missing_engine"
  | "missing_input"
  | "items_failed"
  | "provider_unavailable"
  | "invalid_setting"
  | "conversion_failed"
  | "step_reported"
  | "interrupted"
  | "internal";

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
  readonly first?: number;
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
        sentence: t("failure.keyRejected", {
          engine,
          key: detail.keyLabel ?? "",
        }),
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
      return {
        code,
        sentence: t("failure.itemsFailed", {
          count,
          step,
          first: detail.first ?? 1,
          total: detail.total ?? count,
          reason: detail.reason ?? "",
        }),
        ...action("run.retryFailed", t("failure.action.retryFailed")),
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
