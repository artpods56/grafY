/**
 * Why a step or a Run failed, in words a person can act on.
 *
 * The API reports every failure with one `error_code` and an `error_detail`
 * (the codes in `libs/core/src/grafy_core/domain/run_failures.py`): identifiers
 * and bounded labels only, never a config value, an input or a provider's
 * reply. This module turns a code and its detail into one plain sentence and,
 * when the author can do something about it, the action that fixes it. The
 * step's own message still names the node, the port and the connection at
 * fault; the phrase and the fix are what a person reads first.
 *
 * Pure on purpose: no React, no DOM, no fetch, so the wording is unit-tested
 * directly and any slice may import it.
 */

/** Every reason a failure can give, mirroring the API's `FailureCode`. */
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

const FAILURE_CODES: readonly FailureCode[] = [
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
];

/**
 * The identifiers a detail may hold, as text. A detail never holds a config
 * value, so each label is shown as-is once it is a non-empty string.
 */
export type FailureDetail = Readonly<Record<string, unknown>>;

export function isFailureCode(value: unknown): value is FailureCode {
  return (
    typeof value === "string" && FAILURE_CODES.includes(value as FailureCode)
  );
}

/** One bounded label out of a detail, or `null` when the detail lacks it. */
function detailLabel(detail: FailureDetail | null, key: string): string | null {
  const value = detail?.[key];
  if (typeof value !== "string") return null;
  const label = value.trim();
  return label === "" ? null : label;
}

function providerLabel(detail: FailureDetail | null): string | null {
  return detailLabel(detail, "provider");
}

function portLabel(detail: FailureDetail | null): string | null {
  const port = detailLabel(detail, "port");
  return port === null ? null : `the ${port} input`;
}

function withProvider(
  detail: FailureDetail | null,
  sentence: (provider: string) => string,
  fallback: string,
): string {
  const provider = providerLabel(detail);
  return provider === null ? fallback : sentence(provider);
}

/** What happened, in one sentence that names what the detail identifies. */
export function failurePhrase(
  code: FailureCode,
  detail: FailureDetail | null,
): string {
  switch (code) {
    case "missing_key": {
      const secret = detailLabel(detail, "secret_name");
      return secret === null
        ? "A step is missing its key."
        : `A step is missing its ${secret} key.`;
    }
    case "key_rejected":
      return withProvider(
        detail,
        (provider) => `${provider} did not accept this key.`,
        "The provider did not accept this key.",
      );
    case "missing_engine": {
      const port = portLabel(detail);
      return port === null
        ? "This step has no engine connected."
        : `This step has no engine connected to ${port}.`;
    }
    case "missing_input": {
      const port = portLabel(detail);
      return port === null
        ? "A step is missing a connected input."
        : `A step is missing a connection to ${port}.`;
    }
    case "items_failed":
      return "Running the items of a step did not finish.";
    case "provider_unavailable":
      return withProvider(
        detail,
        (provider) => `${provider} could not be reached.`,
        "The provider could not be reached.",
      );
    case "invalid_setting": {
      const field = detailLabel(detail, "field");
      return field === null
        ? "A step has a setting it cannot use."
        : `A step has a ${field} setting it cannot use.`;
    }
    case "conversion_failed":
      return "A connection could not convert the data it carries.";
    case "step_reported":
      return "A step stopped because of how it is set up.";
    case "interrupted":
      return "The Run was interrupted before it finished.";
    case "internal":
      return "Something failed on Grafy's side.";
  }
}

/**
 * The action that fixes it, when the author can take one. `null` when the
 * step's own message already says what to do (`step_reported`), or when there
 * is nothing to fix on the canvas (`internal`).
 */
export function failureFix(
  code: FailureCode,
  detail: FailureDetail | null,
): string | null {
  switch (code) {
    case "missing_key": {
      const secret = detailLabel(detail, "secret_name");
      return secret === null
        ? "Add the step's key in Workspace Settings, under Credentials, then run again."
        : `Add the ${secret} key in Workspace Settings, under Credentials, then run again.`;
    }
    case "key_rejected":
      return withProvider(
        detail,
        (provider) =>
          `Check the ${provider} key in Workspace Settings, under Credentials, then run again.`,
        "Check this step's key in Workspace Settings, under Credentials, then run again.",
      );
    case "missing_engine": {
      const port = portLabel(detail);
      return port === null
        ? "Connect an engine to this step, then run again."
        : `Connect an engine to ${port}, then run again.`;
    }
    case "missing_input": {
      const port = portLabel(detail);
      return port === null
        ? "Connect the missing input, then run again."
        : `Connect a step or a file to ${port}, then run again.`;
    }
    case "items_failed":
      // The finished items are remembered (ADR 0027): only the failed ones run.
      return "Run it again: the items that already finished are kept, so only the failed ones are retried.";
    case "provider_unavailable":
      return "Wait a moment and run it again. If it keeps failing, check the provider's status.";
    case "invalid_setting": {
      const field = detailLabel(detail, "field");
      return field === null
        ? "Open the step and fix the setting it names."
        : `Open the step and fix its ${field} setting.`;
    }
    case "conversion_failed":
      return "Check what the connection into this step delivers against what its input accepts.";
    case "step_reported":
      return null;
    case "interrupted":
      return "Run it again to resume from what is already fresh.";
    case "internal":
      return null;
  }
}

/**
 * What a failed surface shows: the step's own words, then the fix on its own
 * line. Without a code — a failure recorded before codes were, or an older
 * server — the message passes through unchanged, and an empty message keeps
 * being empty so the caller's fallback still applies.
 */
export function withFailureFix(
  message: string | null,
  code: FailureCode | null,
  detail: FailureDetail | null,
): string | null {
  if (code === null) return message;
  const fix = failureFix(code, detail);
  if (fix === null) return message;
  const sentence =
    message === null || message === "" ? failurePhrase(code, detail) : message;
  return `${sentence}\n${fix}`;
}
