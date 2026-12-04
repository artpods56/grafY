import { exportProject } from "@/lib/api";

/** A safe download name for a portable Project file: `{name}.grafy.json`. */
export function projectFileName(name: string): string {
  const cleaned = name
    .trim()
    .replace(/[\\/:*?"<>|]+/g, "-")
    .replace(/\s+/g, " ")
    .replace(/\.+$/g, "")
    .trim();
  return `${cleaned || "project"}.grafy.json`;
}

/** Fetch the open Project's portable file and hand it to the browser. */
export async function downloadProjectFile(
  workspaceId: string,
  projectId: string,
  fallbackName: string,
): Promise<void> {
  const exported = await exportProject(workspaceId, projectId);
  const blob = new Blob([`${JSON.stringify(exported, null, 2)}\n`], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = projectFileName(exported.name || fallbackName);
    document.body.append(link);
    link.click();
    link.remove();
  } finally {
    URL.revokeObjectURL(url);
  }
}
