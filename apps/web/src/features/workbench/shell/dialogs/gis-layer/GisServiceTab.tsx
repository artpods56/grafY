"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Field, TextInput } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { t } from "@/lib/i18n";

import {
  boundsProblem,
  serviceUrlProblem,
  textTooLong,
  validateWfs,
  validateWms,
  WFS_TYPE_NAME_MAX_LENGTH,
  WFS_URL_MAX_LENGTH,
  WMS_ATTRIBUTION_MAX_LENGTH,
  WMS_LAYER_MAX_LENGTH,
  WMS_STYLE_NAME_MAX_LENGTH,
  WMS_URL_MAX_LENGTH,
  WMS_FORMATS,
  WMS_VERSIONS,
  type ServiceFieldKey,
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
  /** The fields whose errors may show. */
  readonly touched: ReadonlySet<ServiceFieldKey>;
  readonly onFieldLeft: (field: ServiceFieldKey) => void;
}

/**
 * The WMS and WFS tab panel (§3.2): URL, layer or feature type, bounds,
 * attribution, and a collapsible "More options" section with the advanced
 * fields. A field shows its error once it was typed in or left.
 */
export function GisServiceTab({
  kind,
  wms,
  wfs,
  onWmsField,
  onWmsToggleAdvanced,
  onWfsField,
  onWfsToggleAdvanced,
  touched,
  onFieldLeft,
}: GisServiceTabProps) {
  return kind === "wms" ? (
    <WmsFields
      wms={wms}
      onField={onWmsField}
      onToggleAdvanced={onWmsToggleAdvanced}
      touched={touched}
      onFieldLeft={onFieldLeft}
    />
  ) : (
    <WfsFields
      wfs={wfs}
      onField={onWfsField}
      onToggleAdvanced={onWfsToggleAdvanced}
      touched={touched}
      onFieldLeft={onFieldLeft}
    />
  );
}

function urlError(value: string, max: number): string | null {
  if (textTooLong(value, max)) {
    return t("canvas.gisLayer.error.tooLong", { max });
  }
  switch (serviceUrlProblem(value)) {
    case "invalid":
      return t("canvas.gisLayer.error.url");
    case "query":
      return t("canvas.gisLayer.error.urlQuery");
    case "local":
      return t("canvas.gisLayer.error.urlLocal");
    case null:
      return null;
  }
}

/** The error for a required text field: over its limit, else left empty. */
function requiredTextError(
  value: string,
  max: number,
  valid: boolean,
): string | null {
  if (textTooLong(value, max)) {
    return t("canvas.gisLayer.error.tooLong", { max });
  }
  return valid ? null : t("canvas.gisLayer.error.required");
}

function WmsFields({
  wms,
  onField,
  onToggleAdvanced,
  touched,
  onFieldLeft,
}: {
  readonly wms: WmsFormState;
  readonly onField: (
    field: keyof Omit<WmsFormState, "showAdvanced">,
    value: string,
  ) => void;
  readonly onToggleAdvanced: () => void;
  readonly touched: ReadonlySet<ServiceFieldKey>;
  readonly onFieldLeft: (field: ServiceFieldKey) => void;
}) {
  const validation = validateWms(wms);
  const advancedInvalid = !validation.styleName;

  return (
    <div {...stylex.props(s.fieldGroup)} data-gis-service-tab="wms">
      <Field
        label={t("canvas.gisLayer.field.url")}
        error={
          touched.has("wms.url") ? urlError(wms.url, WMS_URL_MAX_LENGTH) : null
        }
      >
        <TextInput
          mono
          value={wms.url}
          onChange={(event) => onField("url", event.target.value)}
          onBlur={() => onFieldLeft("wms.url")}
        />
      </Field>
      <Field
        label={t("canvas.gisLayer.field.wmsLayer")}
        error={
          touched.has("wms.layer")
            ? requiredTextError(
                wms.layer,
                WMS_LAYER_MAX_LENGTH,
                validation.layer,
              )
            : null
        }
      >
        <TextInput
          value={wms.layer}
          onChange={(event) => onField("layer", event.target.value)}
          onBlur={() => onFieldLeft("wms.layer")}
        />
      </Field>
      <BoundsFields
        west={wms.west}
        south={wms.south}
        east={wms.east}
        north={wms.north}
        invalid={!validation.bounds}
        left={touched.has("wms.bounds")}
        onLeft={() => onFieldLeft("wms.bounds")}
        onField={onField}
      />
      <Field
        label={t("canvas.gisLayer.field.attribution")}
        error={
          touched.has("wms.attribution")
            ? requiredTextError(
                wms.attribution,
                WMS_ATTRIBUTION_MAX_LENGTH,
                validation.attribution,
              )
            : null
        }
      >
        <TextInput
          value={wms.attribution}
          onChange={(event) => onField("attribution", event.target.value)}
          onBlur={() => onFieldLeft("wms.attribution")}
        />
      </Field>
      <AdvancedToggle open={wms.showAdvanced} onToggle={onToggleAdvanced} />
      {advancedInvalid && !wms.showAdvanced ? (
        // Submit is blocked by a field this section hides.
        <p {...stylex.props(s.hint)} role="alert">
          {t("canvas.gisLayer.error.advanced")}
        </p>
      ) : null}
      {wms.showAdvanced ? (
        <div {...stylex.props(s.fieldGroup)}>
          <Field label={t("canvas.gisLayer.field.version")}>
            <Select
              block
              aria-label={t("canvas.gisLayer.field.version")}
              value={wms.version || WMS_VERSIONS[0]}
              options={WMS_VERSIONS.map((value) => ({ value, label: value }))}
              onValueChange={(value) => onField("version", value)}
            />
          </Field>
          <Field label={t("canvas.gisLayer.field.format")}>
            <Select
              block
              aria-label={t("canvas.gisLayer.field.format")}
              value={wms.format || WMS_FORMATS[0]}
              options={WMS_FORMATS.map((value) => ({ value, label: value }))}
              onValueChange={(value) => onField("format", value)}
            />
          </Field>
          <Field
            label={t("canvas.gisLayer.field.style")}
            error={
              textTooLong(wms.styleName, WMS_STYLE_NAME_MAX_LENGTH)
                ? t("canvas.gisLayer.error.tooLong", {
                    max: WMS_STYLE_NAME_MAX_LENGTH,
                  })
                : null
            }
          >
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
  touched,
  onFieldLeft,
}: {
  readonly wfs: WfsFormState;
  readonly onField: (
    field: keyof Omit<WfsFormState, "showAdvanced">,
    value: string,
  ) => void;
  readonly onToggleAdvanced: () => void;
  readonly touched: ReadonlySet<ServiceFieldKey>;
  readonly onFieldLeft: (field: ServiceFieldKey) => void;
}) {
  const validation = validateWfs(wfs);
  const advancedInvalid = !validation.bounds || !validation.maxFeatures;

  return (
    <div {...stylex.props(s.fieldGroup)} data-gis-service-tab="wfs">
      <Field
        label={t("canvas.gisLayer.field.url")}
        error={
          touched.has("wfs.url") ? urlError(wfs.url, WFS_URL_MAX_LENGTH) : null
        }
      >
        <TextInput
          mono
          value={wfs.url}
          onChange={(event) => onField("url", event.target.value)}
          onBlur={() => onFieldLeft("wfs.url")}
        />
      </Field>
      <Field
        label={t("canvas.gisLayer.field.featureType")}
        error={
          touched.has("wfs.typeName")
            ? requiredTextError(
                wfs.typeName,
                WFS_TYPE_NAME_MAX_LENGTH,
                validation.typeName,
              )
            : null
        }
      >
        <TextInput
          value={wfs.typeName}
          onChange={(event) => onField("typeName", event.target.value)}
          onBlur={() => onFieldLeft("wfs.typeName")}
        />
      </Field>
      <AdvancedToggle open={wfs.showAdvanced} onToggle={onToggleAdvanced} />
      {advancedInvalid && !wfs.showAdvanced ? (
        // Submit is blocked by a field this section hides.
        <p {...stylex.props(s.hint)} role="alert">
          {t("canvas.gisLayer.error.advanced")}
        </p>
      ) : null}
      {wfs.showAdvanced ? (
        <div {...stylex.props(s.fieldGroup)}>
          <BoundsFields
            west={wfs.west}
            south={wfs.south}
            east={wfs.east}
            north={wfs.north}
            invalid={!validation.bounds}
            left={touched.has("wfs.bounds")}
            onLeft={() => onFieldLeft("wfs.bounds")}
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
  left,
  onLeft,
  onField,
}: {
  readonly west: string;
  readonly south: string;
  readonly east: string;
  readonly north: string;
  readonly invalid: boolean;
  /** Focus has been in the group and moved on. */
  readonly left: boolean;
  readonly onLeft: () => void;
  readonly onField: (
    field: "west" | "south" | "east" | "north",
    value: string,
  ) => void;
}) {
  const values = [west, south, east, north];
  const complete = values.every((value) => value.trim() !== "");
  const problem = boundsProblem({ west, south, east, north });
  // Quiet while the four are still being filled in.
  const show = invalid && (left || complete);
  return (
    <div
      {...stylex.props(s.fieldGroup)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onLeft();
      }}
    >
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
      {show ? (
        <p {...stylex.props(s.hint)} role="alert">
          {problem === "order"
            ? t("canvas.gisLayer.error.bounds")
            : t("canvas.gisLayer.error.boundsIncomplete")}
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
