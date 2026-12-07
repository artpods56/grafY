import { redirect } from "next/navigation";

import { workspaceProjectsPath } from "@/features/workbench/routes";

/**
 * The Library page is gone: the Project's Files panel holds the Workspace
 * Library. An old bookmark lands on the Workspace's Projects.
 */
export default async function WorkspaceLibraryRedirect({
  params,
}: {
  params: Promise<{ workspaceSlug: string }>;
}) {
  const { workspaceSlug } = await params;
  redirect(workspaceProjectsPath(workspaceSlug));
}
