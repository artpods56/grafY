import {
  failureCopy,
  structuredFailureFacts,
  type FailureContext,
  type FailureCopy,
  type FailureFacts,
  type ServerFailureDetail,
} from "./failure-copy";

/**
 * One failure as the server keeps it: the code and detail (B1), and the raw
 * message, which stays for Technical details. A failure recorded without a
 * code (before migration 0007) reads as `internal`: the raw text never
 * reaches a person, because it can hold node ids and exception class names.
 */
export interface ServerFailure {
  readonly code?: string | null;
  readonly detail?: ServerFailureDetail | null;
  readonly message?: string | null;
}

export function readFailureFacts(
  failure: ServerFailure,
  context: FailureContext,
): FailureFacts {
  return failure.code
    ? structuredFailureFacts(failure.code, failure.detail, context)
    : { code: "internal", step: context.step };
}

/** A failure's sentence and its one action: the code first. */
export function readFailureCopy(
  failure: ServerFailure,
  context: FailureContext,
): FailureCopy {
  return failureCopy(readFailureFacts(failure, context));
}
