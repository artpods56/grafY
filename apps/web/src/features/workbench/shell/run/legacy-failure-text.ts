import {
  failureCopy,
  type FailureCopy,
  type FailureFacts,
} from "./failure-copy";

/**
 * Today's failure messages, read into `failure-copy`'s shape until the server
 * sends `error_code` + `error_detail` (B1, slice 09). Anything this does not
 * recognise is `internal`: the raw text never reaches a person, because it can
 * hold node ids and exception class names.
 */

export interface LegacyFailureContext {
  /** The failed step's title. */
  readonly step: string;
  /** A node's title, for the ids today's messages carry. */
  readonly titleOf?: (nodeId: string) => string | undefined;
  /** An input's title on a node, for the port names today's messages carry. */
  readonly inputTitleOf?: (
    nodeId: string,
    portName: string,
  ) => string | undefined;
  /** The engines wired into the failed step: the first names a key failure. */
  readonly engines?: readonly { readonly id: string; readonly title: string }[];
}

/** `_service_build_error` (`node_runner.py:344-354`). */
const SERVICE_BUILD =
  /^Node '([^']+)' could not build the service from node '([^']+)' \(([A-Za-z_][\w.]*)\)$/;
/** A node's own failure, wrapped by the runner (`operator_failure` and kin). */
const OPERATOR_FAILURE =
  /^Node '[^']+' operator \S+ failed \((\w+)\): ([\s\S]+)$/;
const SECRET_UNAVAILABLE =
  /node secret is not configured|NodeSecretUnavailable/i;
const MISSING_INPUT =
  /^(.+?) needs (?:item \d+ of )?“(.+)” connected before it can run\.$/;
/** The planner's unconnected required input (`compile` in the runner). */
const NO_INCOMING =
  /^Node '([^']+)' \(\S+\) required input '([^']+)' has no incoming connection$/;
const REJECTED_KEY =
  /\b(401|unauthori[sz]ed|invalid api key|authentication)\b/i;
/** Ids, class names, tracebacks and raw validation output. */
const TECHNICAL =
  /Traceback|Error\b|Exception|\bnode '|\(\w+Error\)|[0-9a-f]{8}-[0-9a-f]{4}-|pydantic|validation error for|\{|\}/;
const UNREACHABLE =
  /\b(timed? ?out|connection (?:refused|reset|error)|unreachable|503|502)\b/i;

export function legacyFailureFacts(
  message: string | null | undefined,
  context: LegacyFailureContext,
): FailureFacts {
  const text = (message ?? "").trim();
  const { step } = context;
  const firstEngine = context.engines?.[0];

  const build = SERVICE_BUILD.exec(text);
  if (build) {
    const [, , providerId = "", exception = ""] = build;
    const engine =
      context.titleOf?.(providerId) ??
      context.engines?.find((candidate) => candidate.id === providerId)?.title;
    const detail = {
      ...(engine ? { engine } : {}),
      engineNodeId: providerId,
    };
    if (/Secret/i.test(exception)) {
      return { code: "missing_key", step, detail };
    }
    if (/ValidationError/.test(exception)) {
      return { code: "invalid_setting", step, detail: { field: engine ?? "" } };
    }
    return { code: "internal", step };
  }
  const wrapped = OPERATOR_FAILURE.exec(text);
  if (wrapped) {
    const [, , inner = ""] = wrapped;
    if (SECRET_UNAVAILABLE.test(inner)) {
      return legacyFailureFacts(inner, context);
    }
    return TECHNICAL.test(inner)
      ? { code: "internal", step }
      : { code: "step_reported", step, detail: { message: inner.trim() } };
  }
  if (SECRET_UNAVAILABLE.test(text)) {
    return {
      code: "missing_key",
      step,
      detail: firstEngine
        ? { engine: firstEngine.title, engineNodeId: firstEngine.id }
        : {},
    };
  }
  const unconnected = NO_INCOMING.exec(text);
  if (unconnected) {
    const [, nodeId = "", portName = ""] = unconnected;
    return {
      code: "missing_input",
      step: context.titleOf?.(nodeId) ?? step,
      detail: { input: context.inputTitleOf?.(nodeId, portName) ?? portName },
    };
  }
  const input = MISSING_INPUT.exec(text);
  if (input) {
    return { code: "missing_input", step, detail: { input: input[2] ?? "" } };
  }
  if (REJECTED_KEY.test(text) && firstEngine) {
    return {
      code: "key_rejected",
      step,
      detail: { engine: firstEngine.title, engineNodeId: firstEngine.id },
    };
  }
  if (UNREACHABLE.test(text) && firstEngine) {
    return {
      code: "provider_unavailable",
      step,
      detail: { engine: firstEngine.title },
    };
  }
  // A sentence a step wrote for people (UserFacingNodeError) reads as its
  // own; only text that looks technical is hidden behind `internal`.
  if (text && !TECHNICAL.test(text)) {
    return { code: "step_reported", step, detail: { message: text } };
  }
  return { code: "internal", step };
}

/** A legacy message as a sentence and its action. */
export function legacyFailureCopy(
  message: string | null | undefined,
  context: LegacyFailureContext,
): FailureCopy {
  return failureCopy(legacyFailureFacts(message, context));
}
