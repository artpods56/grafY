"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Field, TextInput } from "@/components/ui/field";
import { t } from "@/lib/i18n";

import {
  validateWfs,
  validateWms,
  type WfsFormState,
  type WmsFormState,
} from "./gis-layer-reducer";
import { gisLayerStyles as s } from "./gis-layer.styles";

export interface GisServiceTabProps {
  readonly kind: "wms" | "wfs";
  readonly wms: WmsFormState;
  readonly wfs: WfsFormState;
  readonly onWmsField: (
    field: keyof Omit<WmsFormState, "showAdvanced">,
    value: string,
  ) => void;
  readonly onWmsToggleAdvanced: () => void;
  readonly onWfsField: (
    field: keyof Omit<WfsFormState, "showAdvanced">,
    value: string,
  ) => void;
  readonly onWfsToggleAdvanced: () => void;
}

/**
 * The WMS and WFS tab panel (§3.2): URL, layer or feature type, bounds,
 * attribution, and a collapsible "More options" section with the advanced
 * fields. Required fields show an inline error once they are invalid.
 */
export function GisServiceTab({
  kind,
  wms,
  wfs,
  onWmsField,
  onWmsToggleAdvanced,
  onWfsField,
  onWfsToggleAdvanced,
}: GisServiceTabProps) {
  return kind === "wms" ? (
    <WmsFields
      wms={wms}
      onField={onWmsField}
      onToggleAdvanced={onWmsToggleAdvanced}
    />
  ) : (
    <WfsFields
      wfs={wfs}
      onField={onWfsField}
      onToggleAdvanced={onWfsToggleAdvanced}
    />
  );
}

function WmsFields({
  wms,
  onField,
  onToggleAdvanced,
}: {
  readonly wms: WmsFormState;
  readonly onField: (
    field: keyof Omit<WmsFormState, "showAdvanced">,
    value: string,
  ) => void;
  readonly onToggleAdvanced: () => void;
}) {
  const validation = validateWms(wms);
  const showErrors =
    wms.url !== "" ||
    wms.layer !== "" ||
    wms.west !== "" ||
    wms.south !== "" ||
    wms.east !== "" ||
    wms.north !== "" ||
    wms.attribution !== "";

  return (
    <div {...stylex.props(s.fieldGroup)} data-gis-service-tab="wms">
      <Field
        label={t("canvas.gisLayer.field.url")}
        error={
          showErrors && !validation.url ? t("canvas.gisLayer.error.url") : null
        }
      >
        <TextInput
          mono
          value={wms.url}
          onChange={(event) => onField("url", event.target.value)}
        />
      </Field>
      <Field
        label={t("canvas.gisLayer.field.wmsLayer")}
        error={
          showErrors && !validation.layer
            ? t("canvas.gisLayer.error.required")
            : null
        }
      >
        <TextInput
          value={wms.layer}
          onChange={(event) => onField("layer", event.target.value)}
        />
      </Field>
      <BoundsFields
        west={wms.west}
        south={wms.south}
        east={wms.east}
        north={wms.north}
        invalid={showErrors && !validation.bounds}
        onField={onField}
      />
      <Field
        label={t("canvas.gisLayer.field.attribution")}
        error={
          showErrors && !validation.attribution
            ? t("canvas.gisLayer.error.required")
            : null
        }
      >
        <TextInput
          value={wms.attribution}
          onChange={(event) => onField("attribution", event.target.value)}
        />
      </Field>
      <AdvancedToggle open={wms.showAdvanced} onToggle={onToggleAdvanced} />
      {wms.showAdvanced ? (
        <div {...stylex.props(s.fieldGroup)}>
          <Field label={t("canvas.gisLayer.field.version")}>
            <TextInput
              value={wms.version}
              onChange={(event) => onField("version", event.target.value)}
            />
          </Field>
          <Field label={t("canvas.gisLayer.field.format")}>
            <TextInput
              value={wms.format}
              onChange={(event) => onField("format", event.target.value)}
            />
          </Field>
          <Field label={t("canvas.gisLayer.field.style")}>
            <TextInput
              value={wms.styleName}
              onChange={(event) => onField("styleName", event.target.value)}
            />
          </Field>
        </div>
      ) : null}
    </div>
  );
}

function WfsFields({
  wfs,
  onField,
  onToggleAdvanced,
}: {
  readonly wfs: WfsFormState;
  readonly onField: (
    field: keyof Omit<WfsFormState, "showAdvanced">,
    value: string,
  ) => void;
  readonly onToggleAdvanced: () => void;
}) {
  const validation = validateWfs(wfs);
  const showErrors = wfs.url !== "" || wfs.typeName !== "";

  return (
    <div {...stylex.props(s.fieldGroup)} data-gis-service-tab="wfs">
      <Field
        label={t("canvas.gisLayer.field.url")}
        error={
          showErrors && !validation.url ? t("canvas.gisLayer.error.url") : null
        }
      >
        <TextInput
          mono
          value={wfs.url}
          onChange={(event) => onField("url", event.target.value)}
        />
      </Field>
      <Field
        label={t("canvas.gisLayer.field.featureType")}
        error={
          showErrors && !validation.typeName
            ? t("canvas.gisLayer.error.required")
            : null
        }
      >
        <TextInput
          value={wfs.typeName}
          onChange={(event) => onField("typeName", event.target.value)}
        />
      </Field>
      <AdvancedToggle open={wfs.showAdvanced} onToggle={onToggleAdvanced} />
      {wfs.showAdvanced ? (
        <div {...stylex.props(s.fieldGroup)}>
          <BoundsFields
            west={wfs.west}
            south={wfs.south}
            east={wfs.east}
            north={wfs.north}
            invalid={!validation.bounds}
            onField={onField}
          />
          <Field
            label={t("canvas.gisLayer.field.limit")}
            error={
              !validation.maxFeatures ? t("canvas.gisLayer.error.limit") : null
            }
          >
            <TextInput
              value={wfs.maxFeatures}
              onChange={(event) => onField("maxFeatures", event.target.value)}
            />
          </Field>
        </div>
      ) : null}
    </div>
  );
}

function BoundsFields({
  west,
  south,
  east,
  north,
  invalid,
  onField,
}: {
  readonly west: string;
  readonly south: string;
  readonly east: string;
  readonly north: string;
  readonly invalid: boolean;
  readonly onField: (
    field: "west" | "south" | "east" | "north",
    value: string,
  ) => void;
}) {
  return (
    <div {...stylex.props(s.fieldGroup)}>
      <div {...stylex.props(s.boundRow)}>
        <Field label={t("canvas.gisLayer.field.west")}>
          <TextInput
            value={west}
            onChange={(event) => onField("west", event.target.value)}
          />
        </Field>
        <Field label={t("canvas.gisLayer.field.south")}>
          <TextInput
            value={south}
            onChange={(event) => onField("south", event.target.value)}
          />
        </Field>
        <Field label={t("canvas.gisLayer.field.east")}>
          <TextInput
            value={east}
            onChange={(event) => onField("east", event.target.value)}
          />
        </Field>
        <Field label={t("canvas.gisLayer.field.north")}>
          <TextInput
            value={north}
            onChange={(event) => onField("north", event.target.value)}
          />
        </Field>
      </div>
      {invalid ? (
        <p {...stylex.props(s.hint)} role="alert">
          {t("canvas.gisLayer.error.bounds")}
        </p>
      ) : null}
    </div>
  );
}

function AdvancedToggle({
  open,
  onToggle,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
}) {
  return (
    <button
      type="button"
      {...stylex.props(s.advancedToggle)}
      aria-expanded={open}
      onClick={onToggle}
    >
      {open ? (
        <ChevronDown size={14} aria-hidden="true" />
      ) : (
        <ChevronRight size={14} aria-hidden="true" />
      )}
      {t("canvas.gisLayer.advanced")}
    </button>
  );
}
