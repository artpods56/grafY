import {
  failureCopy,
  structuredFailureFacts,
  type FailureContext,
  type FailureCopy,
  type FailureFacts,
  type ServerFailureDetail,
} from "./failure-copy";
import { legacyFailureFacts } from "./legacy-failure-text";

/**
 * One failure as the server keeps it: the code and detail (B1), and the raw
 * message, which is read only when no code was recorded (a failure from before
 * migration 0007, §16 S-5) and otherwise stays for Technical details.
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
    : legacyFailureFacts(failure.message, context);
}

/** A failure's sentence and its one action: the code first, the text after. */
export function readFailureCopy(
  failure: ServerFailure,
  context: FailureContext,
): FailureCopy {
  return failureCopy(readFailureFacts(failure, context));
}
