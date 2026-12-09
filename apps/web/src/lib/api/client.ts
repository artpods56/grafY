export const API_BASE = "/api";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);
const MAX_ERROR_BODY_CHARACTERS = 4_096;
const MAX_ERROR_DETAIL_CHARACTERS = 2_048;
const MAX_ERROR_TOKEN_READ_AHEAD = 4_096;

const unauthorizedListeners = new Set<() => void>();

export function onUnauthorized(listener: () => void): () => void {
  unauthorizedListeners.add(listener);
  return () => unauthorizedListeners.delete(listener);
}

/** Notify AuthSessionBoundary when a non-fetch channel (WebSocket, XHR tile) observes an expired session. */
export function notifyUnauthorized(): void {
  for (const listener of unauthorizedListeners) listener();
}

export function readBrowserCookie(name: string): string | undefined {
  if (typeof document === "undefined") return undefined;

  const prefix = `${name}=`;
  for (const segment of document.cookie.split(";")) {
    const cookie = segment.trim();
    if (!cookie.startsWith(prefix)) continue;
    const value = cookie.slice(prefix.length);
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return undefined;
}

function isUnsafeMethod(method: string): boolean {
  return !SAFE_METHODS.has(method.toUpperCase());
}

function redactSensitiveValue(
  value: string,
  sensitiveValue: string | undefined,
): string {
  if (!sensitiveValue) return value;
  return value.replaceAll(sensitiveValue, "[REDACTED]");
}

function boundedDetail(value: string, csrfToken: string | undefined): string {
  return redactSensitiveValue(value, csrfToken).slice(
    0,
    MAX_ERROR_DETAIL_CHARACTERS,
  );
}

async function readBoundedResponseText(
  response: Response,
  csrfToken: string | undefined,
): Promise<string> {
  if (!response.body) {
    return "";
  }

  const reader = response.body.getReader();
  const maxBytes =
    MAX_ERROR_BODY_CHARACTERS +
    Math.min(csrfToken?.length ?? 0, MAX_ERROR_TOKEN_READ_AHEAD);
  const decoder = new TextDecoder();
  let bytesRead = 0;
  let streamComplete = false;
  let text = "";

  try {
    while (bytesRead < maxBytes) {
      const result = await reader.read();
      if (result.done) {
        streamComplete = true;
        break;
      }

      const remainingBytes = maxBytes - bytesRead;
      const chunk =
        result.value.byteLength > remainingBytes
          ? result.value.subarray(0, remainingBytes)
          : result.value;
      text += decoder.decode(chunk, { stream: true });
      bytesRead += chunk.byteLength;
      if (chunk.byteLength < result.value.byteLength) break;
    }
    text += decoder.decode();
    return text;
  } finally {
    if (!streamComplete) {
      try {
        await reader.cancel();
      } catch {
        // The response is already being discarded.
      }
    }
  }
}

type ResponseFailure = {
  detail: string;
  /** The server's machine-readable failure code, when it sent one. */
  code?: string;
  /** The offending node id when a rejection points at one step. */
  nodeId?: string;
  /** The offending config field name when a rejection points at one setting. */
  field?: string;
};

const MAX_ERROR_CODE_CHARACTERS = 120;

function isFailurePayload(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

async function responseFailure(
  response: Response,
  csrfToken: string | undefined,
): Promise<ResponseFailure> {
  const fallback = `${response.status} ${response.statusText}`;
  try {
    const body = await readBoundedResponseText(response, csrfToken);
    if (!body) return { detail: fallback };

    let detail = body;
    let code: string | undefined;
    let nodeId: string | undefined;
    let field: string | undefined;
    try {
      const payload: unknown = JSON.parse(body);
      if (typeof payload === "string") {
        detail = payload;
      } else if (isFailurePayload(payload)) {
        // The app's failure envelope is { detail, code, error_id }; FastAPI
        // structured rejections wrap { detail: { code, message, node_id, field } };
        // a proxy answering with plain { detail } simply carries no code.
        const payloadDetail = payload["detail"];
        const payloadCode = payload["code"];
        if (typeof payloadCode === "string") {
          code = payloadCode.slice(0, MAX_ERROR_CODE_CHARACTERS);
        }
        if (typeof payloadDetail === "string") {
          detail = payloadDetail;
        } else if (isFailurePayload(payloadDetail)) {
          if (typeof payloadDetail["message"] === "string") {
            detail = payloadDetail["message"];
          }
          if (!code && typeof payloadDetail["code"] === "string") {
            code = payloadDetail["code"].slice(0, MAX_ERROR_CODE_CHARACTERS);
          }
          if (typeof payloadDetail["node_id"] === "string") {
            nodeId = payloadDetail["node_id"].slice(
              0,
              MAX_ERROR_CODE_CHARACTERS,
            );
          }
          if (typeof payloadDetail["field"] === "string") {
            field = payloadDetail["field"].slice(0, MAX_ERROR_CODE_CHARACTERS);
          }
        }
      }
    } catch {
      // Keep the bounded response text when it is not JSON.
    }
    return {
      detail: boundedDetail(detail, csrfToken),
      code,
      nodeId,
      field,
    };
  } catch {
    return { detail: fallback };
  }
}

export interface ApiErrorOptions {
  readonly nodeId?: string;
  readonly field?: string;
  /** The API's `X-Request-ID` for the failed call, for matching a server log line. */
  readonly requestId?: string;
}

export class ApiError extends Error {
  status: number;
  detail: string;
  code?: string;
  nodeId?: string;
  field?: string;
  requestId?: string;
  constructor(
    status: number,
    detail: string,
    code?: string,
    options?: ApiErrorOptions,
  ) {
    super(`API error ${status}: ${detail}`);
    this.name = "ApiError";
    this.status = status;
    this.detail = detail;
    this.code = code;
    this.nodeId = options?.nodeId;
    this.field = options?.field;
    this.requestId = options?.requestId;
  }
}

interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal;
}

/**
 * Send raw bytes to an upload target the API handed back.
 *
 * `kind: "api"` targets are owned by this origin: send the session cookie and
 * CSRF token. `kind: "storage"` targets are self-authorizing signed URLs: send
 * only the required signed headers, even when the hostname is same-origin.
 */
export async function putUploadBytes(
  target: {
    kind: "api" | "storage";
    url: string;
    headers?: Readonly<Record<string, string>>;
  },
  bytes: BodyInit,
  contentType: string,
  signal?: AbortSignal,
): Promise<void> {
  const headers: Record<string, string> = {
    ...(target.headers ?? {}),
  };
  if (contentType && headers["Content-Type"] === undefined) {
    headers["Content-Type"] = contentType;
  }

  if (target.kind === "api") {
    const csrfToken = readBrowserCookie("grafy_csrf");
    if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
    const response = await fetch(target.url, {
      method: "PUT",
      headers,
      body: bytes,
      credentials: "same-origin",
      signal,
      redirect: "error",
    });
    if (!response.ok) {
      const failure = await responseFailure(response, csrfToken);
      throw new ApiError(response.status, failure.detail, failure.code, {
        nodeId: failure.nodeId,
        field: failure.field,
        requestId: response.headers.get("X-Request-ID") ?? undefined,
      });
    }
    return;
  }

  const response = await fetch(target.url, {
    method: "PUT",
    headers,
    body: bytes,
    credentials: "omit",
    signal,
    redirect: "error",
  });
  if (!response.ok) {
    const failure = await responseFailure(response, undefined);
    throw new ApiError(response.status, failure.detail, failure.code, {
      nodeId: failure.nodeId,
      field: failure.field,
    });
  }
}

export async function request<T>(
  method: string,
  path: string,
  options: RequestOptions = {},
): Promise<T> {
  const { body, signal } = options;
  const normalizedMethod = method.toUpperCase();
  const csrfToken = isUnsafeMethod(normalizedMethod)
    ? readBrowserCookie("grafy_csrf")
    : undefined;
  const headers: Record<string, string> = { Accept: "application/json" };
  if (csrfToken) headers["X-CSRF-Token"] = csrfToken;
  const init: RequestInit = {
    method: normalizedMethod,
    headers,
    credentials: "same-origin",
    signal,
  };
  if (body !== undefined) {
    if (typeof FormData !== "undefined" && body instanceof FormData) {
      init.body = body;
    } else {
      headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(body);
    }
  }

  const res = await fetch(`${API_BASE}${path}`, init);
  if (!res.ok) {
    if (res.status === 401 && path !== "/v1/auth/session") {
      notifyUnauthorized();
    }
    const failure = await responseFailure(res, csrfToken);
    throw new ApiError(res.status, failure.detail, failure.code, {
      nodeId: failure.nodeId,
      field: failure.field,
      requestId: res.headers.get("X-Request-ID") ?? undefined,
    });
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}
