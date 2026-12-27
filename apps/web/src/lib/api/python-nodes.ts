import { ApiError, request } from "./client";
import type {
  PythonPreviewRequest,
  PythonPreview,
  PythonApplyRequest,
  PythonApplyResponse,
  PythonAddInputRequest,
  PythonAddInputResponse,
  PythonRenamePortRequest,
  PythonRenamePortResponse,
  PythonDiagnostic,
} from "./contract";
import { projectPath } from "./project-path";

export interface PythonNodeAddress {
  workspaceId: string;
  projectId: string;
  nodeId: string;
}

function path(
  { workspaceId, projectId, nodeId }: PythonNodeAddress,
  action: string,
) {
  return projectPath(
    workspaceId,
    projectId,
    `/nodes/${encodeURIComponent(nodeId)}/python/${action}`,
  );
}

export function previewPythonCode(
  address: PythonNodeAddress,
  body: PythonPreviewRequest,
) {
  return request<PythonPreview>("POST", path(address, "preview"), { body });
}

export function applyPythonCode(
  address: PythonNodeAddress,
  body: PythonApplyRequest,
) {
  return request<PythonApplyResponse>("POST", path(address, "apply"), { body });
}

export function addPythonInput(
  address: PythonNodeAddress,
  body: PythonAddInputRequest,
) {
  return request<PythonAddInputResponse>("POST", path(address, "add-input"), {
    body,
  });
}

export function renamePythonPort(
  address: PythonNodeAddress,
  body: PythonRenamePortRequest,
) {
  return request<PythonRenamePortResponse>(
    "POST",
    path(address, "rename-port"),
    { body },
  );
}

function diagnostic(item: unknown): item is PythonDiagnostic {
  if (!item || typeof item !== "object") return false;
  return (
    "message" in item &&
    typeof item.message === "string" &&
    "code" in item &&
    typeof item.code === "string" &&
    (!("line" in item) || item.line == null || typeof item.line === "number") &&
    (!("column" in item) ||
      item.column == null ||
      typeof item.column === "number")
  );
}

export function pythonFailure(error: unknown) {
  const conflict = error instanceof ApiError && error.status === 409;
  const items =
    error instanceof ApiError &&
    error.status === 422 &&
    error.code === "python.invalid_python_code"
      ? error.extensions?.diagnostics
      : null;
  const diagnostics: PythonDiagnostic[] = Array.isArray(items)
    ? items.filter(diagnostic)
    : [];
  const message = conflict
    ? "The Project changed. Review the latest version and try again."
    : error instanceof ApiError
      ? error.detail
      : error instanceof Error
        ? error.message
        : "The Python request failed.";
  return { conflict, diagnostics, message };
}
