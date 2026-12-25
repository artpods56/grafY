"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import type { ArtifactRef } from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { Select, type SelectOption } from "@/components/ui/select";
import { t } from "@/lib/i18n";
import { WorkbenchModal } from "@/features/workbench/authoring/WorkbenchModal";

import {
  canSubmitGisLayer,
  defaultMapTarget,
  GIS_TITLE_MAX_LENGTH,
  gisLayerReducer,
  gisLayerTitleTooLong,
  initialGisLayerState,
  isAcceptedForTab,
  isGisLayerDirty,
  resolvedGisLayerTitle,
  type GisFileTab as GisFileTabKind,
  type GisLayerState,
  type GisLayerTab,
  type GpkgLayerOption,
  type MapTarget,
} from "./gis-layer-reducer";
import { GisFileTab, type LibraryArtifactOption } from "./GisFileTab";
import {
  GisLayerTabs,
  GIS_LAYER_TAB_ORDER,
  gisLayerPanelId,
  gisLayerTabId,
} from "./GisLayerTabs";
import { GisServiceTab } from "./GisServiceTab";
import { gisLayerStyles as s } from "./gis-layer.styles";

export type { LibraryArtifactOption } from "./GisFileTab";

export interface ComposeMapOption {
  readonly id: string;
  readonly title: string;
}

export interface AddGisLayerDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialTab?: GisLayerTab;
  readonly initialMapTarget?: MapTarget;
  readonly composeMaps: readonly ComposeMapOption[];
  readonly libraryItems: readonly LibraryArtifactOption[];
  /**
   * Upload a file picked on `tab` and resolve with its ref; rejects on failure
   * or abort. A ref the tab cannot use is shown as the wrong kind of file.
   */
  readonly uploadFile: (
    file: File,
    signal: AbortSignal,
    tab: GisFileTabKind,
  ) => Promise<ArtifactRef>;
  /** Read the layer list of a GeoPackage; rejects on failure or abort. */
  readonly loadGpkgLayers: (
    artifactId: string,
    signal: AbortSignal,
  ) => Promise<readonly GpkgLayerOption[]>;
  /**
   * Commit the layer. Resolves `true` when the dialog should close, `false`
   * (or a rejection) to keep it open with the submit error notice.
   */
  readonly onSubmit: (state: GisLayerState) => boolean | Promise<boolean>;
}

const ID_PREFIX = "gis-layer-dialog";

/**
 * The unified "Add map layer" dialog (§3.2). A `WorkbenchModal` at
 * `size="catalog"` with a fill body: a tab rail on the left (a scroll strip
 * on compact), the active tab's panel on the right, and a title + map-target
 * row above the action footer. The whole body is one `<form>` so Enter
 * submits; its `onKeyDown` stops every key except Escape from reaching the
 * canvas.
 *
 * The dialog is decoupled from the API client: `uploadFile` and
 * `loadGpkgLayers` arrive as props, so Wave 3's hook plugs straight in.
 */
export function AddGisLayerDialog({
  open,
  onOpenChange,
  initialTab = "geojson",
  initialMapTarget,
  composeMaps,
  libraryItems,
  uploadFile,
  loadGpkgLayers,
  onSubmit,
}: AddGisLayerDialogProps) {
  const [state, dispatch] = React.useReducer(
    gisLayerReducer,
    { initialTab, initialMapTarget, composeMaps },
    (init) => {
      const base = initialGisLayerState();
      const withTab = { ...base, tab: init.initialTab };
      const target =
        init.initialMapTarget ??
        defaultMapTarget(
          init.composeMaps.map((map) => map.id),
          null,
        );
      return { ...withTab, mapTarget: target };
    },
  );

  // One submit at a time. The ref refuses a second click before React has
  // drawn the disabled button; a successful submit holds it until reopening.
  const submittingRef = React.useRef(false);
  const [submitting, setSubmitting] = React.useState(false);

  // Reset to a fresh state each time the dialog opens.
  const [wasOpen, setWasOpen] = React.useState(open);
  if (wasOpen !== open) {
    setWasOpen(open);
    if (open) {
      setSubmitting(false);
      dispatch({
        type: "reset",
        tab: initialTab,
        mapTarget:
          initialMapTarget ??
          defaultMapTarget(
            composeMaps.map((map) => map.id),
            null,
          ),
      });
    }
  }

  // One upload per file tab: picking on one tab leaves another's running.
  const uploadAbortsRef = React.useRef(
    new Map<GisFileTabKind, AbortController>(),
  );
  const layersAbortRef = React.useRef<AbortController | null>(null);

  // Abort in-flight work when the dialog closes or unmounts.
  React.useEffect(() => {
    if (!open) return;
    submittingRef.current = false;
    const uploads = uploadAbortsRef.current;
    return () => {
      for (const controller of uploads.values()) controller.abort();
      uploads.clear();
      layersAbortRef.current?.abort();
      layersAbortRef.current = null;
    };
  }, [open]);

  // Load the GeoPackage layer list when a new gpkg file becomes ready.
  // Depends only on the artifact id: the reducer drops stale responses, so a
  // late promise for a superseded file is ignored there.
  const gpkgFile = state.files.gpkg;
  const gpkgArtifactId =
    gpkgFile.phase === "ready" ? gpkgFile.ref.artifact_id : null;
  React.useEffect(() => {
    if (gpkgArtifactId === null) return;
    const controller = new AbortController();
    layersAbortRef.current?.abort();
    layersAbortRef.current = controller;
    dispatch({ type: "layers-loading", artifactId: gpkgArtifactId });
    loadGpkgLayers(gpkgArtifactId, controller.signal).then(
      (layers) => {
        if (controller.signal.aborted) return;
        dispatch({
          type: "layers-loaded",
          artifactId: gpkgArtifactId,
          layers,
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        dispatch({
          type: "layers-failed",
          artifactId: gpkgArtifactId,
          message,
        });
      },
    );
  }, [gpkgArtifactId, loadGpkgLayers]);

  const handleFilePicked = React.useCallback(
    (tab: GisFileTabKind, file: File) => {
      uploadAbortsRef.current.get(tab)?.abort();
      const controller = new AbortController();
      uploadAbortsRef.current.set(tab, controller);
      dispatch({ type: "file-upload-start", tab, name: file.name });
      uploadFile(file, controller.signal, tab).then(
        (ref) => {
          if (controller.signal.aborted) return;
          if (!isAcceptedForTab(ref, tab)) {
            dispatch({
              type: "file-upload-failed",
              tab,
              message: t("canvas.gisLayer.file.wrongType", {
                file: file.name,
              }),
            });
            return;
          }
          dispatch({
            type: "file-upload-success",
            tab,
            ref,
            name: file.name,
          });
        },
        (error: unknown) => {
          if (controller.signal.aborted) return;
          const message =
            error instanceof Error ? error.message : String(error);
          dispatch({ type: "file-upload-failed", tab, message });
        },
      );
    },
    [uploadFile],
  );

  const handleLibraryPick = React.useCallback(
    (tab: GisFileTabKind, item: LibraryArtifactOption) => {
      if (!isAcceptedForTab(item.ref, tab)) {
        dispatch({
          type: "file-upload-failed",
          tab,
          message: t("canvas.gisLayer.file.wrongType", { file: item.name }),
        });
        return;
      }
      dispatch({
        type: "file-upload-success",
        tab,
        ref: item.ref,
        name: item.name,
      });
    },
    [],
  );

  const handleCancelUpload = React.useCallback(() => {
    const tab = state.tab;
    if (tab === "geojson" || tab === "gpkg" || tab === "raster") {
      uploadAbortsRef.current.get(tab)?.abort();
      uploadAbortsRef.current.delete(tab);
      // Return the tab's file state to empty so the picker shows again.
      dispatch({ type: "file-cleared", tab });
    }
  }, [state.tab]);

  const handleRetryLayers = React.useCallback(() => {
    if (gpkgArtifactId === null) return;
    const controller = new AbortController();
    layersAbortRef.current?.abort();
    layersAbortRef.current = controller;
    dispatch({ type: "layers-loading", artifactId: gpkgArtifactId });
    loadGpkgLayers(gpkgArtifactId, controller.signal).then(
      (layers) => {
        if (controller.signal.aborted) return;
        dispatch({
          type: "layers-loaded",
          artifactId: gpkgArtifactId,
          layers,
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : String(error);
        dispatch({
          type: "layers-failed",
          artifactId: gpkgArtifactId,
          message,
        });
      },
    );
  }, [gpkgArtifactId, loadGpkgLayers]);

  const dirty = isGisLayerDirty(state);
  const canSubmit = canSubmitGisLayer(state);
  const resolvedTitle = resolvedGisLayerTitle(state);

  const mapTargetOptions: SelectOption[] = [
    { value: "none", label: t("canvas.gisLayer.map.none") },
    { value: "new", label: t("canvas.gisLayer.map.new") },
    ...composeMaps.map((map) => ({ value: `id:${map.id}`, label: map.title })),
  ];
  const mapTargetValue =
    state.mapTarget.kind === "none"
      ? "none"
      : state.mapTarget.kind === "new"
        ? "new"
        : `id:${state.mapTarget.nodeId}`;

  const libraryForTab = React.useMemo(() => {
    const tab = state.tab;
    if (tab !== "geojson" && tab !== "gpkg" && tab !== "raster") return [];
    return libraryItems.filter((item) => isAcceptedForTab(item.ref, tab));
  }, [state.tab, libraryItems]);

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!open || submittingRef.current || !canSubmit) return;
    submittingRef.current = true;
    setSubmitting(true);
    dispatch({ type: "submit-error", message: null });
    let ok = false;
    try {
      ok = await onSubmit(state);
    } catch {
      ok = false;
    }
    if (ok) {
      onOpenChange(false);
      return;
    }
    submittingRef.current = false;
    setSubmitting(false);
    dispatch({ type: "submit-error", message: t("canvas.gisLayer.failed") });
  };

  // A file let go over the dialog is the dialog's alone: the canvas behind it
  // must not upload it too, and the browser must not open it. The canvas
  // listens on the document and skips events that are already handled.
  const keepFileDrag = (event: React.DragEvent) => {
    if (!event.dataTransfer.types.includes("Files")) return;
    event.preventDefault();
    event.stopPropagation();
  };

  // Keep canvas shortcuts (U, A, Delete, …) from firing while this form has
  // focus; Escape still bubbles so the modal's dismiss guard sees it.
  const guardKeys = (event: React.KeyboardEvent) => {
    if (event.key !== "Escape") event.stopPropagation();
  };

  const renderTabContent = (tab: GisLayerTab) => {
    const fileTab: GisFileTabKind | null =
      tab === "geojson" || tab === "gpkg" || tab === "raster" ? tab : null;
    if (fileTab) {
      return (
        <GisFileTab
          tab={fileTab}
          fileState={state.files[fileTab]}
          layersState={state.layers}
          libraryItems={libraryForTab}
          idPrefix={ID_PREFIX}
          onFilePicked={(file) => handleFilePicked(fileTab, file)}
          onLibraryPick={(item) => handleLibraryPick(fileTab, item)}
          onClearFile={() => dispatch({ type: "file-cleared", tab: fileTab })}
          onCancelUpload={handleCancelUpload}
          onLayerSelected={(name) => dispatch({ type: "layer-selected", name })}
          onLayerManualName={(name) =>
            dispatch({ type: "layer-manual-name", name })
          }
          onRetryLayers={handleRetryLayers}
        />
      );
    }
    return (
      <GisServiceTab
        kind={tab === "wms" ? "wms" : "wfs"}
        wms={state.wms}
        wfs={state.wfs}
        onWmsField={(field, value) =>
          dispatch({ type: "wms-field", field, value })
        }
        onWmsToggleAdvanced={() => dispatch({ type: "wms-toggle-advanced" })}
        onWfsField={(field, value) =>
          dispatch({ type: "wfs-field", field, value })
        }
        onWfsToggleAdvanced={() => dispatch({ type: "wfs-toggle-advanced" })}
        touched={state.touched}
        onFieldLeft={(field) => dispatch({ type: "service-field-left", field })}
      />
    );
  };

  return (
    // The header and backdrop sit outside the form; React bubbles their events
    // here through the portal.
    <div
      style={{ display: "contents" }}
      onDragOver={keepFileDrag}
      onDrop={keepFileDrag}
    >
      <WorkbenchModal
        open={open}
        onOpenChange={onOpenChange}
        title={t("canvas.gisLayer.title")}
        size="catalog"
        bodyLayout="fill"
        dirty={dirty}
        discardTitle={t("canvas.gisLayer.discard.title")}
        discardBody={t("canvas.gisLayer.discard.body")}
      >
        <form
          {...stylex.props(s.form)}
          data-gis-layer-dialog=""
          onSubmit={handleSubmit}
          onKeyDown={guardKeys}
          onDragOver={keepFileDrag}
          onDrop={keepFileDrag}
        >
          <div {...stylex.props(s.split)}>
            <GisLayerTabs
              tab={state.tab}
              onTabChange={(tab) => dispatch({ type: "tab", tab })}
              idPrefix={ID_PREFIX}
            />
            <div {...stylex.props(s.panel)}>
              {GIS_LAYER_TAB_ORDER.map((tab) => (
                <div
                  key={tab}
                  role="tabpanel"
                  id={gisLayerPanelId(ID_PREFIX, tab)}
                  aria-labelledby={gisLayerTabId(ID_PREFIX, tab)}
                  hidden={tab !== state.tab}
                  // A StyleX `display` would undo `hidden` on the other panels.
                  {...stylex.props(tab === state.tab && s.fieldGroup)}
                >
                  {tab === state.tab ? renderTabContent(tab) : null}
                </div>
              ))}

              <Field
                label={t("canvas.gisLayer.field.title")}
                error={
                  gisLayerTitleTooLong(state)
                    ? t("canvas.gisLayer.error.tooLong", {
                        max: GIS_TITLE_MAX_LENGTH,
                      })
                    : null
                }
              >
                <TextInput
                  value={state.titles[state.tab]}
                  placeholder={resolvedTitle}
                  onChange={(event) =>
                    dispatch({
                      type: "title",
                      tab: state.tab,
                      value: event.target.value,
                    })
                  }
                />
              </Field>

              <Field label={t("canvas.gisLayer.map.field")}>
                <Select
                  block
                  aria-label={t("canvas.gisLayer.map.field")}
                  value={mapTargetValue}
                  options={mapTargetOptions}
                  onValueChange={(value) => {
                    const target: MapTarget =
                      value === "none"
                        ? { kind: "none" }
                        : value === "new"
                          ? { kind: "new" }
                          : { kind: "existing", nodeId: value.slice(3) };
                    dispatch({ type: "map-target", target });
                  }}
                />
              </Field>

              {state.submitError ? (
                <Notice tone="danger">{state.submitError}</Notice>
              ) : null}
            </div>
          </div>

          <div {...stylex.props(s.actions)}>
            <Button
              type="button"
              variant="secondary"
              onClick={() => onOpenChange(false)}
            >
              {t("canvas.gisLayer.cancel")}
            </Button>
            <Button
              type="submit"
              variant="primary"
              disabled={!canSubmit || submitting}
            >
              {t("canvas.gisLayer.submit")}
            </Button>
          </div>
        </form>
      </WorkbenchModal>
    </div>
  );
}
