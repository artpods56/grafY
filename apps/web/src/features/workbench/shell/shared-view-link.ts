/**
 * A link to one view of a Project: which Graph is open and where the camera
 * looks. The route names the Project; the query names the rest:
 *
 *   /workspaces/{slug}/projects/{projectId}?graph={graphId}&at={x},{y},{zoom}
 *
 * `at` is the world point at the middle of the canvas, so the same place lands
 * in the middle of a screen of any size. A link carries no permission: whoever
 * opens it still needs access to the Workspace.
 */

import { STAGE_VIEW_PARAM } from "../routes";
import type { ProjectViewMode, ProjectViewTarget } from "./project-views";

export const GRAPH_PARAM = "graph";
export const CAMERA_PARAM = "at";
const NAMED_GRAPH_PARAM = "namedGraph";

export interface SharedCamera {
  readonly x: number;
  readonly y: number;
  readonly zoom: number;
}

export interface SharedView {
  readonly graphId: string | null;
  readonly camera: SharedCamera | null;
  readonly namedGraphId?: string;
}

export function parseSharedView(search: URLSearchParams): SharedView {
  const graphId = search.get(GRAPH_PARAM)?.trim() || null;
  const namedGraphId = search.get(NAMED_GRAPH_PARAM)?.trim();
  if (graphId && namedGraphId) return { graphId, namedGraphId, camera: null };
  return { graphId, camera: parseCamera(search.get(CAMERA_PARAM)) };
}

function parseCamera(value: string | null): SharedCamera | null {
  if (value === null) return null;
  const parts = value.split(",");
  if (parts.length !== 3) return null;
  const x = Number(parts[0]);
  const y = Number(parts[1]);
  const zoom = Number(parts[2]);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(zoom)) {
    return null;
  }
  // `viewAt` clamps the zoom to the canvas range; zero or less is no zoom at all.
  if (zoom <= 0) return null;
  return { x, y, zoom };
}

export function formatCamera(camera: SharedCamera): string {
  // Whole world units and three zoom digits are finer than anyone can see.
  const zoom = Number(camera.zoom.toFixed(3));
  return `${Math.round(camera.x)},${Math.round(camera.y)},${zoom}`;
}

/** Share only the saved layout and its owner, without local inspection or camera state. */
export function savedProjectViewHref(
  current: string,
  target: ProjectViewTarget,
  mode: ProjectViewMode,
): string {
  const url = new URL(current);
  url.hash = "";
  url.search = "";
  url.searchParams.set(GRAPH_PARAM, target.graphId);
  url.searchParams.set(STAGE_VIEW_PARAM, target.viewId);
  if (mode === "use") url.searchParams.set("mode", mode);
  return url.href;
}

/** A named boundary lives inside a definition. A copied link always needs both. */
export function namedGraphHref(
  current: string,
  graphId: string,
  frameId: string,
): string {
  const url = new URL(current);
  url.hash = "";
  url.search = "";
  url.searchParams.set(GRAPH_PARAM, graphId);
  url.searchParams.set(NAMED_GRAPH_PARAM, frameId);
  return url.href;
}

/** The address of this view, keeping any other query the page carries. */
export function sharedViewHref(
  current: string,
  graphId: string,
  camera: SharedCamera | null,
): string {
  const url = new URL(current);
  url.hash = "";
  url.searchParams.set(GRAPH_PARAM, graphId);
  url.searchParams.delete(CAMERA_PARAM);
  url.searchParams.delete(NAMED_GRAPH_PARAM);
  // Commas stay readable: URLSearchParams would write them as %2C.
  const query = url.searchParams.toString();
  const at = camera === null ? "" : `&${CAMERA_PARAM}=${formatCamera(camera)}`;
  return `${url.origin}${url.pathname}?${query}${at}`;
}

/**
 * What a shared link still asks of the canvas once the Project is open.
 * `wait` until the Project's Graphs are known and nothing is loading; `open`
 * the named Graph when another one is showing; `look` once the right Graph is
 * up; `done` when there is nothing (more) to do, including a Graph the
 * Project no longer holds, whose camera would point at nothing.
 */
export type SharedViewStep =
  | { readonly kind: "wait" }
  | { readonly kind: "open"; readonly graphId: string }
  | { readonly kind: "look"; readonly camera: SharedCamera }
  | { readonly kind: "done" };

export function nextSharedViewStep(
  view: SharedView,
  canvas: {
    readonly openGraphId: string | null;
    /** null until the Project head has arrived. */
    readonly projectGraphIds: readonly string[] | null;
    readonly loading: boolean;
  },
): SharedViewStep {
  if (view.graphId === null && view.camera === null) return { kind: "done" };
  if (canvas.loading || canvas.openGraphId === null) return { kind: "wait" };
  if (view.graphId !== null && view.graphId !== canvas.openGraphId) {
    if (canvas.projectGraphIds === null) return { kind: "wait" };
    if (!canvas.projectGraphIds.includes(view.graphId)) return { kind: "done" };
    return { kind: "open", graphId: view.graphId };
  }
  if (view.camera === null) return { kind: "done" };
  return { kind: "look", camera: view.camera };
}
