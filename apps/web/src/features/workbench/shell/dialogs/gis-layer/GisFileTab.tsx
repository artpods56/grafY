"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { FileUp, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { DelayedSpinner } from "@/components/ui/pending";
import { Select, type SelectOption } from "@/components/ui/select";
import { t } from "@/lib/i18n";

import {
  type FileState,
  type GisFileTab as GisFileTabKind,
  type GpkgLayerOption,
  type LayersState,
} from "./gis-layer-reducer";
import { gisLayerStyles as s } from "./gis-layer.styles";
import type { ArtifactRef } from "@/lib/api";

/** One row the Library picker offers for a file tab. */
export interface LibraryArtifactOption {
  readonly ref: ArtifactRef;
  readonly name: string;
}

/** The file extensions each tab's picker accepts. */
const TAB_ACCEPT: Record<GisFileTabKind, string> = {
  geojson: ".geojson,application/geo+json",
  gpkg: ".gpkg",
  raster: ".tiff,.tif,image/tiff",
};

/** The label a GPKG layer option draws in the dropdown. */
function layerOptionLabel(layer: GpkgLayerOption): string {
  const parts: string[] = [layer.title || layer.name, layer.geometryType];
  if (layer.featureCount != null) {
    parts.push(t("canvas.gisLayer.layer.count", { count: layer.featureCount }));
  }
  parts.push(layer.crs ?? t("canvas.gisLayer.layer.noCrs"));
  return parts.join(", ");
}

export interface GisFileTabProps {
  readonly tab: GisFileTabKind;
  readonly fileState: FileState;
  readonly layersState: LayersState;
  readonly libraryItems: readonly LibraryArtifactOption[];
  readonly idPrefix: string;
  /** A file the person picked or dropped; the parent runs the upload. */
  readonly onFilePicked: (file: File) => void;
  readonly onLibraryPick: (item: LibraryArtifactOption) => void;
  readonly onClearFile: () => void;
  readonly onCancelUpload: () => void;
  readonly onLayerSelected: (name: string | null) => void;
  readonly onLayerManualName: (name: string) => void;
  readonly onRetryLayers: () => void;
}

/**
 * The GeoJSON, GeoPackage and Raster tab panel (§3.2): drag-and-drop or a
 * file picker, a Library list filtered to the tab's accepted types, the
 * upload progress with a cancel, and — for GeoPackage — the layer dropdown
 * with a manual-name fallback when reading the layers fails.
 */
export function GisFileTab({
  tab,
  fileState,
  layersState,
  libraryItems,
  idPrefix,
  onFilePicked,
  onLibraryPick,
  onClearFile,
  onCancelUpload,
  onLayerSelected,
  onLayerManualName,
  onRetryLayers,
}: GisFileTabProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [dragActive, setDragActive] = React.useState(false);
  const isGpkg = tab === "gpkg";

  const pickFile = (file: File | undefined | null) => {
    if (file) onFilePicked(file);
  };

  const librarySectionId = `${idPrefix}-library`;

  return (
    <div {...stylex.props(s.fieldGroup)} data-gis-file-tab={tab}>
      {fileState.phase === "ready" ? (
        <div {...stylex.props(s.fileReady)}>
          <span {...stylex.props(s.fileReadyName)}>{fileState.name}</span>
          <IconButton
            label={t("canvas.gisLayer.file.clear")}
            size="xs"
            variant="ghost"
            onClick={onClearFile}
          >
            <X size={12} aria-hidden="true" />
          </IconButton>
        </div>
      ) : fileState.phase === "uploading" ? (
        <div {...stylex.props(s.fileReady)} role="status">
          <DelayedSpinner pending size={14} />
          <span {...stylex.props(s.fileReadyName)}>
            {t("canvas.gisLayer.file.uploading", { file: fileState.name })}
          </span>
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={onCancelUpload}
          >
            {t("canvas.gisLayer.file.cancelUpload")}
          </Button>
        </div>
      ) : fileState.phase === "failed" ? (
        <Notice tone="danger">{fileState.message}</Notice>
      ) : null}

      {fileState.phase === "empty" || fileState.phase === "failed" ? (
        <>
          <div
            {...stylex.props(s.dropZone)}
            data-drag-active={dragActive || undefined}
            onDragOver={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setDragActive(true);
            }}
            onDragLeave={() => setDragActive(false)}
            onDrop={(event) => {
              event.preventDefault();
              event.stopPropagation();
              setDragActive(false);
              pickFile(event.dataTransfer.files[0]);
            }}
          >
            <FileUp size={20} aria-hidden="true" />
            <span>{t("canvas.gisLayer.file.drop")}</span>
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => inputRef.current?.click()}
            >
              {t("canvas.gisLayer.file.upload")}
            </Button>
            <input
              ref={inputRef}
              type="file"
              accept={TAB_ACCEPT[tab]}
              style={{ display: "none" }}
              onChange={(event) => {
                pickFile(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>

          <div {...stylex.props(s.fieldGroup)} id={librarySectionId}>
            <p {...stylex.props(s.sectionLabel)}>
              {t("canvas.gisLayer.file.library")}
            </p>
            {libraryItems.length === 0 ? (
              <p {...stylex.props(s.hint)}>{t("canvas.gisLayer.file.empty")}</p>
            ) : (
              <ul {...stylex.props(s.libraryList)}>
                {libraryItems.map((item) => (
                  <li key={item.ref.artifact_id}>
                    <button
                      type="button"
                      {...stylex.props(s.libraryItem)}
                      onClick={() => onLibraryPick(item)}
                    >
                      <span {...stylex.props(s.libraryItemName)}>
                        {item.name}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      ) : null}

      {isGpkg && fileState.phase === "ready" ? (
        <GpkgLayerFields
          layersState={layersState}
          onLayerSelected={onLayerSelected}
          onLayerManualName={onLayerManualName}
          onRetryLayers={onRetryLayers}
        />
      ) : null}
    </div>
  );
}

function GpkgLayerFields({
  layersState,
  onLayerSelected,
  onLayerManualName,
  onRetryLayers,
}: {
  readonly layersState: LayersState;
  readonly onLayerSelected: (name: string | null) => void;
  readonly onLayerManualName: (name: string) => void;
  readonly onRetryLayers: () => void;
}) {
  if (layersState.phase === "idle" || layersState.phase === "loading") {
    return (
      <p {...stylex.props(s.hint)} role="status">
        <DelayedSpinner pending size={12} />{" "}
        {t("canvas.gisLayer.layer.loading")}
      </p>
    );
  }

  if (layersState.phase === "failed") {
    return (
      <div {...stylex.props(s.fieldGroup)}>
        <Notice
          tone="danger"
          action={
            <Button
              type="button"
              size="xs"
              variant="secondary"
              onClick={onRetryLayers}
            >
              {t("canvas.gisLayer.layer.retry")}
            </Button>
          }
        >
          {t("canvas.gisLayer.layer.failed")}
        </Notice>
        <Field label={t("canvas.gisLayer.layer.field")}>
          <TextInput
            value={layersState.manualName}
            onChange={(event) => onLayerManualName(event.target.value)}
          />
        </Field>
      </div>
    );
  }

  // phase === "ready"
  if (layersState.layers.length === 0) {
    return <Notice tone="warning">{t("canvas.gisLayer.layer.none")}</Notice>;
  }
  const noneReadable = layersState.layers.every((layer) => !layer.readable);
  const options: SelectOption[] = layersState.layers.map((layer) => ({
    value: layer.name,
    label: layerOptionLabel(layer),
    disabled: !layer.readable,
  }));
  return (
    <div {...stylex.props(s.fieldGroup)}>
      {noneReadable ? (
        <Notice tone="warning">
          {t("canvas.gisLayer.layer.noneReadable")}
        </Notice>
      ) : null}
      <Field label={t("canvas.gisLayer.layer.field")}>
        <Select
          block
          aria-label={t("canvas.gisLayer.layer.field")}
          value={layersState.selected}
          options={options}
          onValueChange={(value) => onLayerSelected(value)}
          placeholder={t("canvas.gisLayer.layer.field")}
        />
      </Field>
    </div>
  );
}
