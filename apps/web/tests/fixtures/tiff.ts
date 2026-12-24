import { expect, type Page, type APIResponse } from "@playwright/test";
import { randomUUID } from "node:crypto";
import type {
  Project,
  ProjectHead,
  UploadResponse,
  UploadTarget,
} from "../../src/lib/api/contract";
import { firstWorkspace } from "./api";

export async function post(
  page: Page,
  path: string,
  data: unknown,
): Promise<APIResponse> {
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
  return response;
}

export async function savedTiffCanvas(
  page: Page,
  files: readonly string[],
  read: (name: string) => Promise<Buffer>,
) {
  const workspace = await firstWorkspace(page);
  const base = `/workspaces/${workspace.id}`;
  const project: Project = await (
    await post(page, `${base}/projects`, { name: "TIFF archive demonstration" })
  ).json();
  const projectPath = `${base}/projects/${project.id}`;
  const artifacts: { id: string; filename: string }[] = [];
  for (const filename of files) {
    const bytes = await read(filename);
    const target: UploadTarget = await (
      await post(page, `${base}/uploads`, {
        filename,
        byte_size: bytes.length,
        content_type: "image/tiff",
      })
    ).json();
    const cookies = await page.context().cookies();
    const csrf = cookies.find((cookie) => cookie.name === "grafy_csrf")?.value;
    const upload = await page.request.put(
      target.kind === "api" ? `/api${target.url}` : target.url,
      {
        data: bytes,
        headers: {
          ...target.headers,
          "Content-Type": "image/tiff",
          Origin: process.env.E2E_STACK_ORIGIN ?? "",
          ...(target.kind === "api" && csrf
            ? { "X-CSRF-Token": decodeURIComponent(csrf) }
            : {}),
        },
      },
    );
    expect(upload.ok()).toBeTruthy();
    const item: UploadResponse = await (
      await post(page, `${base}/uploads/${target.upload_id}/complete`, {})
    ).json();
    if (!item.artifact_id) throw new Error(`No artifact for ${filename}`);
    await post(page, `${base}/library/artifacts/from-upload`, {
      artifact_id: item.artifact_id,
      original_filename: filename,
    });
    artifacts.push({ id: item.artifact_id, filename });
  }
  const headResponse = await page.request.get(`/api/v1${projectPath}/head`);
  const head: ProjectHead = await headResponse.json();
  await post(page, `${projectPath}/commands`, {
    command_id: randomUUID(),
    room_epoch: head.room_epoch,
    observed_sequence: head.collaboration_sequence,
    commands: [
      {
        kind: "in_graph",
        graph_id: "main",
        command: {
          kind: "replace_presentation",
          presentation: {
            views: [],
            cards: artifacts.map((artifact, index) => ({
              id: `card-${randomUUID()}`,
              artifact_ref: {
                artifact_id: artifact.id,
                artifact_type: "file.tiff",
                schema_version: 1,
              },
              // The frame takes this height, so the card is about 390px with
              // its label and the row step below leaves its zoom bar clear.
              position: {
                x: (index % 2) * 720,
                y: Math.floor(index / 2) * 640,
              },
              layout: { width: 550, body_height: 360 },
            })),
          },
        },
      },
    ],
  });
  const latest: ProjectHead = await (
    await page.request.get(`/api/v1${projectPath}/head`)
  ).json();
  await post(page, `${projectPath}/checkpoints`, {
    expected_room_epoch: latest.room_epoch,
    expected_sequence: latest.collaboration_sequence,
  });
  const url = `/workspaces/${workspace.slug}/projects/${project.id}`;
  return { url, artifacts, projectPath, head: latest };
}
