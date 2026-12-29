"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import useSWR, { useSWRConfig } from "swr";

import { type ArtifactRef } from "@/lib/api";
import {
  createArtifact,
  createdArtifactToRef,
  getTiffRegionDiff,
} from "@/lib/api/artifacts";
import { ApiError } from "@/lib/api/client";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";

import {
  TiffArtifactView,
  type PixelPolygon,
  type TiffDiffControl,
  type TiffRegionEditorSession,
} from "../TiffArtifactView";
import { tiffRegionChanges } from "../tiff-region-diff";
import { readTiffWindow } from "../tiff-window";
import { useVirtualRaster } from "../virtual-raster";
import {
  TiffRegionsEditControls,
  type TiffRegionsEditControlsProps,
} from "../editors/tiff-text-regions/TiffRegionsEditControls";
import {
  parseCenterline,
  parseTiffTextRegionsPayload,
  serializeTiffTextRegionsPayload,
  type TiffTextRegionsPayload,
} from "../editors/tiff-text-regions/types";
import type { TiffTextRegionsEditorAction } from "../editors/tiff-text-regions/tiff-text-regions-editor-reducer";
import { PaneLiveToolDock } from "../presentation/pane-live-tools";
import type {
  PaneSelection,
  PaneToolResultPreview,
} from "../presentation/selection-tools";
import type {
  ArtifactPaneRendererProps,
  PaneLiveToolHost,
} from "../presentation/types";
import { useTiffLiveToolOutput } from "../presentation/tiff-live-tools";
import { useLiveNodeTool } from "../presentation/useLiveNodeTool";
import type { ResultOrigin } from "../recognition-history";
import { record } from "./payload";
import { reduceTiffTextEditSession } from "./tiff-text-edit-session";

function editingOverlay({
  source,
  raster,
  window,
  regions,
}: TiffTextRegionsPayload) {
  return {
    sourceRef: source,
    rasterRef: raster ?? null,
    page: window.page,
    bounds: window,
    polygons: regions.map((region) => region.polygon),
    centerlines: regions.map((region) => region.centerline),
    readings: regions.map((region) =>
      region.readingField === "reading" ? (region.reading?.text ?? null) : null,
    ),
  };
}

function isPolygon(value: unknown): value is PixelPolygon {
  return (
    Array.isArray(value) &&
    value.length >= 3 &&
    value.every(
      (point: unknown) =>
        Array.isArray(point) &&
        point.length === 2 &&
        point.every(
          (coordinate: unknown) =>
            typeof coordinate === "number" &&
            Number.isFinite(coordinate) &&
            coordinate >= 0,
        ),
    )
  );
}

/** A stored ref read off the wire, keeping the type it actually names. */
function refOf(value: unknown, fallbackType: string): ArtifactRef | null {
  const ref = record(value);
  const artifactId = ref?.artifact_id;
  if (typeof artifactId !== "string" || !artifactId) return null;
  return {
    artifact_id: artifactId,
    artifact_type:
      typeof ref?.artifact_type === "string" ? ref.artifact_type : fallbackType,
    schema_version:
      typeof ref?.schema_version === "number" ? ref.schema_version : 1,
  };
}

function overlayPayload(payload: unknown) {
  const value = record(payload);
  const sourceRef = refOf(value?.source, "file.tiff");
  const rasterRef = refOf(value?.raster, "image.virtual_raster");
  const window = readTiffWindow(record(value?.window) ?? {});
  if (!sourceRef || !window || !Array.isArray(value?.regions)) return null;

  const polygons: PixelPolygon[] = [];
  const centerlines: (PixelPolygon | undefined)[] = [];
  const readings: (string | null)[] = [];
  let hasReadings = false;
  for (const region of value.regions) {
    const item = record(region);
    const polygon = item?.polygon;
    if (!isPolygon(polygon)) return null;
    polygons.push(polygon);
    centerlines.push(parseCenterline(item?.centerline));
    const reading = record(item?.reading)?.text;
    readings.push(
      typeof reading === "string" && reading.trim() ? reading : null,
    );
    hasReadings ||= item !== null && "reading" in item;
  }
  return {
    sourceRef,
    rasterRef,
    page: window.page,
    polygons,
    centerlines,
    bounds: window,
    readings: hasReadings ? readings : undefined,
  };
}

export async function fetchTiffTextOverlay(
  url: string,
  { signal }: { readonly signal?: AbortSignal } = {},
) {
  const response = await fetch(url, {
    signal,
    credentials: "same-origin",
    headers: { Accept: "application/json" },
  });
  if (!response.ok)
    throw new ApiError(response.status, "Could not load text regions.");
  const rawPayload = record(await response.json());
  const overlay = overlayPayload(rawPayload);
  if (!rawPayload || !overlay) throw new Error("Invalid text regions.");
  // Set on a result that was derived from another: there is something to compare.
  const derivedFrom = response.headers?.get("X-Grafy-Derived-From") ?? null;
  return { url, rawPayload, overlay, derivedFrom };
}

/**
 * A TIFF-text result read for drawing: its scan, window and region outlines.
 * A canvas card's settled picture and its live viewer read through this one
 * key, so a card that goes live reuses what it already fetched. A null url
 * reads nothing and keeps the last result, so the picture holds while the
 * next one is on its way. With `fetch` off (an offscreen card) it requests
 * nothing and returns only what is already cached.
 */
export function useTiffTextOverlay(url: string | null, fetch = true) {
  const { cache } = useSWRConfig();
  const { data, error } = useSWR(fetch ? url : null, fetchTiffTextOverlay, {
    keepPreviousData: true,
    // An artifact's regions never change, and the preview queue reads them ahead.
    revalidateIfStale: false,
  });
  if (data !== undefined || fetch || url === null) return { data, error };
  const cached: TiffTextOverlayRead | undefined = cache.get(url)?.data;
  return { data: cached, error };
}

type TiffTextOverlayRead = Awaited<ReturnType<typeof fetchTiffTextOverlay>>;

/** The overlay of `url` itself, not one held from the result before it. */
export function currentTiffOverlay(
  data: TiffTextOverlayRead | undefined,
  url: string | null,
) {
  return data?.url === url ? data?.overlay : undefined;
}

const NO_PENDING_ACTIONS: readonly TiffTextRegionsEditorAction[] = [];

export function TiffTextArtifact({
  url,
  workspaceId,
  height,
  recognized = false,
  origin,
  overview = false,
  inputNotice,
  artifactRef,
  editing = false,
  canEdit = false,
  active = true,
  onEditingChange,
  onSaveArtifact,
  onReplaceArtifact,
  EditControls = TiffRegionsEditControls,
  placeholder,
  viewportProps,
  onRequestOpenInStage,
  liveTools,
}: {
  /** The result to draw, or null while its producer has none that is current. */
  url: string | null;
  workspaceId: string;
  /** A card's plate height. Omitted in a pane, which fills its body. */
  height?: number;
  recognized?: boolean;
  origin?: ResultOrigin;
  overview?: boolean;
  /**
   * Set when `url` is the producer's input regions, shown while it has no
   * recognized result of its own: says what is shown and why.
   */
  inputNotice?: string;
  artifactRef?: ArtifactRef;
  editing?: boolean;
  canEdit?: boolean;
  active?: boolean;
  onEditingChange?: (editing: boolean) => void;
  onSaveArtifact?: (nextRef: ArtifactRef) => void;
  onReplaceArtifact?: ArtifactPaneRendererProps["onReplaceArtifact"];
  EditControls?: React.ComponentType<TiffRegionsEditControlsProps>;
  /** Shown while there is no result and no scan to keep open. */
  placeholder?: React.ReactNode;
  /** For the element holding the scan; a placeholder does not get them. */
  viewportProps?: React.ComponentProps<"div"> & {
    "data-cell-interactive-viewport"?: string;
  };
  /** Opens the scan in the Stage. A pane leaves this unset. */
  onRequestOpenInStage?: () => void;
  /** The Graph whose steps may run on the window or regions selected here. */
  liveTools?: PaneLiveToolHost;
}) {
  // The previous result keeps the scan, and so the zoom and pan, while the next
  // one is on its way.
  const { data, error } = useTiffTextOverlay(url);
  // A live tool's merge asked for while the editor is not open yet: the pane is
  // still reading the artifact it runs on, so the action waits for `start`.
  const pendingEdit = useRef<readonly TiffTextRegionsEditorAction[]>([]);
  const [session, dispatch] = useEffectReducer(
    reduceTiffTextEditSession,
    { kind: "inactive" },
    (effect, send) => {
      void createArtifact(effect.workspaceId, {
        artifact_type: effect.artifact.artifact_type,
        schema_version: effect.artifact.schema_version,
        payload: effect.payload,
        derived_from_artifact_id: effect.artifact.artifact_id,
      }).then(
        (created) => {
          const nextRef = createdArtifactToRef(created);
          if (onReplaceArtifact) {
            const result = onReplaceArtifact(
              nextRef,
              effect.artifact.artifact_id,
            );
            if (!result.ok) {
              send({
                type: "save_failed",
                effect,
                message:
                  result.reason === "forbidden"
                    ? "You can no longer edit this card."
                    : "The card changed or was removed. Your edits were not applied.",
              });
              return;
            }
            onEditingChange?.(false);
          } else {
            onSaveArtifact?.(nextRef);
          }
          send({ type: "saved", effect });
        },
        (failure: unknown) =>
          send({
            type: "save_failed",
            effect,
            message:
              failure instanceof Error
                ? failure.message
                : "Could not save text regions.",
          }),
      );
    },
  );
  const current = currentTiffOverlay(data, url);
  const parsed = useMemo(() => {
    if (editing && canEdit && current && data) {
      return parseTiffTextRegionsPayload(data.rawPayload);
    }
    return null;
  }, [editing, canEdit, data, current]);

  useEffect(() => {
    if (parsed?.ok && url) {
      dispatch({
        type: "start",
        url,
        payload: parsed.payload,
        readingField: recognized ? "reading" : "text",
        apply: pendingEdit.current,
      });
      pendingEdit.current = NO_PENDING_ACTIONS;
    } else {
      pendingEdit.current = NO_PENDING_ACTIONS;
      dispatch({ type: "stop" });
    }
  }, [dispatch, parsed, recognized, url]);

  const activeSession =
    editing && canEdit && session.kind !== "inactive" && session.url === url
      ? session
      : null;
  const state = activeSession?.editor ?? null;
  const dispatchEdit = useCallback(
    (action: TiffTextRegionsEditorAction) => dispatch({ type: "edit", action }),
    [dispatch],
  );
  const editPayload = state?.payload;
  const liveOverlay = useMemo(
    () => (editPayload ? editingOverlay(editPayload) : current),
    [editPayload, current],
  );
  // --- changes since the origin ----------------------------------------------
  // Held per artifact, so showing another result starts with changes hidden.
  const [diffFor, setDiffFor] = useState<string | null>(null);
  const diffArtifactId = artifactRef?.artifact_id;
  // Reset the toggle when the artifact changes, so returning to a result
  // already compared starts with changes hidden again, not silently on.
  const [prevDiffArtifactId, setPrevDiffArtifactId] = useState(diffArtifactId);
  if (prevDiffArtifactId !== diffArtifactId) {
    setPrevDiffArtifactId(diffArtifactId);
    setDiffFor(null);
  }
  const diffOffered =
    diffArtifactId !== undefined &&
    data?.url === url &&
    Boolean(data?.derivedFrom) &&
    inputNotice === undefined &&
    state === null;
  const diffOn = diffOffered && diffFor === diffArtifactId;
  const { data: diff, error: diffError } = useSWR(
    diffOn ? ["tiff-region-diff", workspaceId, diffArtifactId] : null,
    ([, workspace, artifact]) => getTiffRegionDiff(workspace, artifact),
    { revalidateIfStale: false },
  );
  // A diff that counts other regions than the ones drawn cannot be placed.
  const changes = useMemo(
    () =>
      diff && current && diff.summary.target_total === current.polygons.length
        ? tiffRegionChanges(diff)
        : undefined,
    [diff, current],
  );
  let diffStatus: TiffDiffControl["status"] = "idle";
  if (diffOn) {
    if (changes) diffStatus = "ready";
    else diffStatus = diff || diffError ? "error" : "loading";
  }
  // Memoized, like the overlay, so a render does not republish the pane chrome.
  const diffControl = useMemo<TiffDiffControl | undefined>(
    () =>
      diffOffered
        ? {
            pressed: diffOn,
            onToggle: () =>
              setDiffFor(diffOn ? null : (diffArtifactId ?? null)),
            summary: changes?.summary,
            status: diffStatus,
          }
        : undefined,
    [diffOffered, diffOn, diffArtifactId, changes, diffStatus],
  );

  const displayOverlay = useMemo(() => {
    if (!liveOverlay) return undefined;
    // Each region and ghost has to be told apart, so no overview drawing.
    if (changes) return { ...liveOverlay, overview: false, diff: changes };
    return overview || inputNotice !== undefined
      ? { ...liveOverlay, overview, notice: inputNotice }
      : liveOverlay;
  }, [liveOverlay, overview, inputNotice, changes]);
  // Tool inputs always follow detection. A held picture while loading is
  // never a source of regions, tool arguments or recognition provenance.
  const scanRef = liveOverlay?.rasterRef ?? liveOverlay?.sourceRef;
  const { data: linkedRaster } = useVirtualRaster(
    workspaceId,
    liveTools && scanRef?.artifact_type === "image.virtual_raster"
      ? scanRef.artifact_id
      : undefined,
  );
  const held = !scanRef ? data?.overlay : undefined;
  const scan = scanRef ?? held?.rasterRef ?? held?.sourceRef;
  const artifactId = scan?.artifact_id;
  const viewerKey =
    liveOverlay?.sourceRef.artifact_id ??
    held?.sourceRef.artifact_id ??
    artifactId;
  const scanPreview = useMemo(
    () =>
      held
        ? undefined
        : {
            virtual:
              scan?.artifact_type === "image.virtual_raster" &&
              scan.schema_version === 1,
            sourceId: liveOverlay?.sourceRef.artifact_id,
            resultId: liveOverlay ? artifactRef?.artifact_id : undefined,
            recognized: recognized && inputNotice === undefined,
            origin,
          },
    [held, scan, liveOverlay, artifactRef, recognized, inputNotice, origin],
  );
  // The editor's own failure line: the save in flight has nothing to say yet.
  const sessionError =
    activeSession?.kind === "editing" ? activeSession.error : null;
  const regionEditor: TiffRegionEditorSession | undefined = useMemo(
    () =>
      canEdit &&
      artifactRef &&
      onEditingChange &&
      (onSaveArtifact || onReplaceArtifact)
        ? {
            active: state !== null,
            canEdit: Boolean(current),
            state,
            dispatch: dispatchEdit,
            onStartEdit: () => onEditingChange(true),
            renderControls: ({ shortcutsActive, view }) =>
              state && (
                <EditControls
                  view={view}
                  state={state}
                  dispatch={dispatchEdit}
                  shortcutsActive={active && shortcutsActive}
                  saving={activeSession?.kind === "saving"}
                  error={sessionError}
                  onSave={() =>
                    dispatch({
                      type: "save",
                      workspaceId,
                      artifact: artifactRef,
                    })
                  }
                  onClose={() => onEditingChange(false)}
                />
              ),
          }
        : undefined,
    [
      active,
      activeSession?.kind,
      sessionError,
      artifactRef,
      canEdit,
      current,
      dispatch,
      dispatchEdit,
      EditControls,
      onEditingChange,
      onSaveArtifact,
      onReplaceArtifact,
      state,
      workspaceId,
    ],
  );

  // --- live tools ------------------------------------------------------------
  const host = liveTools !== undefined;
  // The page area these regions were detected in.
  const window = liveOverlay?.bounds;
  const selectedRegions = useMemo(() => {
    if (!state) return null;
    const regions = state.payload.regions;
    const chosen = state.selectedRegions.filter(
      (index) => regions[index] !== undefined,
    );
    return chosen.length > 0 ? chosen : null;
  }, [state]);

  const selection = useMemo<PaneSelection | null>(() => {
    if (scanRef && state && selectedRegions) {
      // The subset goes out as a whole `ocr.tiff_text_regions@1` payload, so the
      // node sees exactly what the person had selected.
      const regions = state.payload.regions;
      return {
        kind: "tiff-regions-subset",
        tiffRef: scanRef,
        regionsPayload: serializeTiffTextRegionsPayload({
          ...state.payload,
          regions: selectedRegions.flatMap((index) => {
            const region = regions[index];
            return region ? [region] : [];
          }),
        }),
        regionCount: selectedRegions.length,
      };
    }
    if (scanRef && window) {
      return {
        kind: "tiff-window",
        tiffRef: scanRef,
        raster: linkedRaster,
        window,
      };
    }
    return artifactRef ? { kind: "artifact-value", ref: artifactRef } : null;
  }, [artifactRef, scanRef, linkedRaster, selectedRegions, state, window]);

  const liveTool = useLiveNodeTool({
    workspaceId,
    host: liveTools ?? null,
    selection: host ? selection : null,
    scopeKey: `${scanRef?.artifact_id ?? artifactRef?.artifact_id ?? "tiff"}:${window?.page ?? 0}`,
  });
  const output = useTiffLiveToolOutput(
    workspaceId,
    liveTool.result,
    selection?.kind === "tiff-regions-subset" ? selectedRegions : null,
  );
  const { result: liveResult, dismiss: dismissResult } = liveTool;
  const previewRegions =
    output?.kind === "regions" ? output.regions : undefined;

  /** Runs an editing action, opening the region editor first when it is closed. */
  const editRegions = useCallback(
    (action: TiffTextRegionsEditorAction) => {
      if (state) {
        dispatchEdit(action);
        return;
      }
      if (!regionEditor?.canEdit) return;
      pendingEdit.current = [action];
      regionEditor.onStartEdit();
    },
    [dispatchEdit, regionEditor, state],
  );

  const preview = useMemo<PaneToolResultPreview | null>(() => {
    const primaryRef = liveResult?.primaryRef;
    if (!liveResult || !primaryRef || !liveTools) return null;
    const openBeside = {
      id: "open-beside",
      label: "Open beside",
      onSelect: () => {
        liveTools.onOpenArtifactBeside(primaryRef, liveResult.tool.title);
        dismissResult();
      },
    };
    if (output?.kind === "regions") {
      const { regions } = output;
      const canMerge = canEdit && regionEditor !== undefined;
      const actions = [
        ...(canMerge
          ? [
              {
                id: "merge",
                label: "Add to draft",
                primary: true,
                onSelect: () => {
                  editRegions({ type: "merge_regions", regions });
                  dismissResult();
                },
              },
            ]
          : []),
        ...(canMerge && window
          ? [
              {
                id: "replace",
                label: "Replace in window",
                onSelect: () => {
                  editRegions({
                    type: "replace_regions_in_window",
                    window: { ...window },
                    regions,
                  });
                  dismissResult();
                },
              },
            ]
          : []),
        openBeside,
      ];
      return {
        summary: `Detected ${regions.length} ${regions.length === 1 ? "region" : "regions"}`,
        actions,
        onDismiss: dismissResult,
      };
    }
    if (output?.kind === "readings") {
      const { readings } = output;
      return {
        summary: `Read text for ${readings.length} ${readings.length === 1 ? "region" : "regions"}`,
        actions: [
          ...(canEdit && regionEditor !== undefined
            ? [
                {
                  id: "apply-readings",
                  label: "Apply readings",
                  primary: true,
                  onSelect: () => {
                    editRegions({
                      type: "apply_recognized_readings",
                      readings,
                    });
                    dismissResult();
                  },
                },
              ]
            : []),
          openBeside,
        ],
        onDismiss: dismissResult,
      };
    }
    return {
      summary: `${liveResult.tool.title} finished`,
      actions: [{ ...openBeside, primary: true }],
      onDismiss: dismissResult,
    };
  }, [
    canEdit,
    dismissResult,
    editRegions,
    liveResult,
    liveTools,
    output,
    regionEditor,
    window,
  ]);

  if (!artifactId) {
    if (url === null) return placeholder;
    return (
      <p role="status">
        {error ? "Text overlay unavailable." : "Loading text regions…"}
      </p>
    );
  }
  let outdatedNotice: string | undefined;
  if (data && data.url !== url) {
    if (url === null) outdatedNotice = "Regions hidden until the next run.";
    else if (error) outdatedNotice = "Text overlay unavailable.";
    else outdatedNotice = "Loading text regions…";
  }
  return (
    <div
      {...viewportProps}
      style={
        height === undefined ? { height: "100%", minHeight: 0 } : { height }
      }
    >
      {parsed && !parsed.ok && <p role="alert">{parsed.reason}</p>}
      <TiffArtifactView
        workspaceId={workspaceId}
        artifactId={artifactId}
        viewerKey={viewerKey}
        name={
          recognized && inputNotice === undefined
            ? "Recognized text"
            : "Detected text"
        }
        preview={scanPreview}
        overlay={
          displayOverlay ??
          (held && { page: held.page, bounds: held.bounds, polygons: [] })
        }
        outdatedNotice={outdatedNotice}
        regionEditor={regionEditor}
        onRequestOpenInStage={onRequestOpenInStage}
        previewRegions={previewRegions}
        diffControl={diffControl}
      />
      {liveTools ? (
        <PaneLiveToolDock
          liveTool={liveTool}
          canStartRun={liveTools.canStartRun}
          label={
            selection?.kind === "tiff-regions-subset"
              ? `${selection.regionCount} ${selection.regionCount === 1 ? "region" : "regions"}`
              : undefined
          }
          preview={preview}
        />
      ) : null}
    </div>
  );
}
