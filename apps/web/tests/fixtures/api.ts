import { expect, type Page } from "@playwright/test";

import type { components } from "../../src/lib/api/generated/grafy";

type Schemas = components["schemas"];

/** POSTs to the API as the signed-in browser session, with its CSRF token. */
async function post(page: Page, path: string, data: unknown): Promise<unknown> {
  const cookies = await page.context().cookies();
  const csrf = cookies.find((cookie) => cookie.name === "grafy_csrf")?.value;
  const response = await page.request.post(`/api/v1${path}`, {
    data,
    headers: {
      Origin: process.env.E2E_STACK_ORIGIN ?? "",
      ...(csrf ? { "X-CSRF-Token": decodeURIComponent(csrf) } : {}),
    },
  });
  expect(
    response.ok(),
    `${path}: ${response.status()} ${await response.text()}`,
  ).toBeTruthy();
  return response.json();
}

/** The signed-in user's first Workspace. */
export async function firstWorkspace(
  page: Page,
): Promise<Schemas["WorkspaceResponse"]> {
  const response = await page.request.get("/api/v1/workspaces");
  expect(response.ok()).toBeTruthy();
  const workspaces: Schemas["WorkspaceResponse"][] = await response.json();
  const workspace = workspaces[0];
  if (!workspace) throw new Error("No Workspace after login");
  return workspace;
}

/**
 * Creates a saved Project through the API (which addresses a Workspace by id)
 * and returns the web paths, which address it by slug.
 */
export async function createProject(
  page: Page,
  name: string,
): Promise<{ id: string; path: string; projectsPath: string }> {
  const workspace = await firstWorkspace(page);
  const project = (await post(page, `/workspaces/${workspace.id}/projects`, {
    name,
  })) as Schemas["ProjectResponse"];
  const projectsPath = `/workspaces/${workspace.slug}/projects`;
  return {
    id: project.id,
    path: `${projectsPath}/${project.id}`,
    projectsPath,
  };
}
