"use client";

import { t } from "@/lib/i18n";
import * as stylex from "@stylexjs/stylex";

import type {
  GeoRenderCategorizedPointStyle,
  GeoRenderFillStyle,
  GeoRenderLabelStyle,
  GeoRenderLineStyle,
  GeoRenderPointCategory,
  GeoRenderPointStyle,
  GeoRenderRasterStyle,
  GeoRenderVectorStyle,
} from "@/lib/api";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ColorField, ColorWell } from "@/components/ui/color-field";
import { Field, TextInput } from "@/components/ui/field";
import { Select } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";

import { clampedNumberChange } from "./control-primitives";
import { s } from "./styles";
import { DEFAULT_LABEL_STYLE } from "./style-constants";

export function FillControls({
  title,
  value,
  onChange,
}: {
  title: string;
  value: GeoRenderFillStyle;
  onChange: (value: GeoRenderFillStyle) => void;
}) {
  return (
    <div {...stylex.props(s.section)}>
      <span {...stylex.props(s.sectionTitle)}>{title}</span>
      <Switch
        size="dense"
        className="nodrag nopan nowheel"
        label={t("stage.map.enabled")}
        checked={value.enabled}
        onCheckedChange={(enabled) => onChange({ ...value, enabled })}
      />
      <div {...stylex.props(s.controlGrid)}>
        <ColorField
          size="dense"
          className="nodrag nopan nowheel"
          label={t("stage.map.color")}
          value={value.color}
          onChange={(color) => onChange({ ...value, color })}
        />
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.opacity")}
          value={value.opacity}
          min={0}
          max={1}
          step={0.05}
          onValueChange={(opacity) => onChange({ ...value, opacity })}
        />
      </div>
    </div>
  );
}

export function LineControls({
  title,
  value,
  onChange,
}: {
  title: string;
  value: GeoRenderLineStyle;
  onChange: (value: GeoRenderLineStyle) => void;
}) {
  return (
    <div {...stylex.props(s.section)}>
      <span {...stylex.props(s.sectionTitle)}>{title}</span>
      <Switch
        size="dense"
        className="nodrag nopan nowheel"
        label={t("stage.map.enabled")}
        checked={value.enabled}
        onCheckedChange={(enabled) => onChange({ ...value, enabled })}
      />
      <div {...stylex.props(s.controlGrid)}>
        <ColorField
          size="dense"
          className="nodrag nopan nowheel"
          label={t("stage.map.color")}
          value={value.color}
          onChange={(color) => onChange({ ...value, color })}
        />
        <Field
          label={t("stage.map.width")}
          size="dense"
          className="nodrag nopan nowheel"
        >
          <TextInput
            type="number"
            value={value.width}
            min={0}
            max={64}
            step={0.5}
            onChange={clampedNumberChange(0, 64, (width) =>
              onChange({ ...value, width }),
            )}
          />
        </Field>
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.opacity")}
          value={value.opacity}
          min={0}
          max={1}
          step={0.05}
          onValueChange={(opacity) => onChange({ ...value, opacity })}
        />
      </div>
    </div>
  );
}

export function PointControls({
  value,
  onChange,
}: {
  value: GeoRenderPointStyle;
  onChange: (value: GeoRenderPointStyle) => void;
}) {
  return (
    <div {...stylex.props(s.section)}>
      <span {...stylex.props(s.sectionTitle)}>{t("stage.map.point")}</span>
      <Switch
        size="dense"
        className="nodrag nopan nowheel"
        label={t("stage.map.enabled")}
        checked={value.enabled}
        onCheckedChange={(enabled) => onChange({ ...value, enabled })}
      />
      <div {...stylex.props(s.controlGrid)}>
        <ColorField
          size="dense"
          className="nodrag nopan nowheel"
          label={t("stage.map.color")}
          value={value.color}
          onChange={(color) => onChange({ ...value, color })}
        />
        <ColorField
          size="dense"
          className="nodrag nopan nowheel"
          label={t("stage.map.stroke")}
          value={value.stroke_color}
          onChange={(stroke_color) => onChange({ ...value, stroke_color })}
        />
        <Field
          label={t("stage.map.radius")}
          size="dense"
          className="nodrag nopan nowheel"
        >
          <TextInput
            type="number"
            value={value.radius}
            min={0}
            max={128}
            step={0.5}
            onChange={clampedNumberChange(0, 128, (radius) =>
              onChange({ ...value, radius }),
            )}
          />
        </Field>
        <Field
          label={t("stage.map.strokeWidth")}
          size="dense"
          className="nodrag nopan nowheel"
        >
          <TextInput
            type="number"
            value={value.stroke_width}
            min={0}
            max={32}
            step={0.5}
            onChange={clampedNumberChange(0, 32, (stroke_width) =>
              onChange({ ...value, stroke_width }),
            )}
          />
        </Field>
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.opacity")}
          value={value.opacity}
          min={0}
          max={1}
          step={0.05}
          onValueChange={(opacity) => onChange({ ...value, opacity })}
        />
      </div>
    </div>
  );
}

export function LabelControls({
  value,
  onChange,
}: {
  value: GeoRenderLabelStyle;
  onChange: (value: GeoRenderLabelStyle) => void;
}) {
  return (
    <div {...stylex.props(s.section)}>
      <span {...stylex.props(s.sectionTitle)}>{t("stage.map.label")}</span>
      <div {...stylex.props(s.controlGrid)}>
        <Field
          label={t("stage.map.property")}
          size="dense"
          xstyle={s.controlWide}
          className="nodrag nopan nowheel"
        >
          <TextInput
            value={value.property}
            onChange={(event) =>
              onChange({ ...value, property: event.currentTarget.value })
            }
          />
        </Field>
        <ColorField
          size="dense"
          className="nodrag nopan nowheel"
          label={t("stage.map.color")}
          value={value.color}
          onChange={(color) => onChange({ ...value, color })}
        />
        <ColorField
          size="dense"
          className="nodrag nopan nowheel"
          label={t("stage.map.halo")}
          value={value.halo_color}
          onChange={(halo_color) => onChange({ ...value, halo_color })}
        />
        <Field
          label={t("stage.map.size")}
          size="dense"
          className="nodrag nopan nowheel"
        >
          <TextInput
            type="number"
            value={value.size}
            min={6}
            max={72}
            step={1}
            onChange={clampedNumberChange(6, 72, (size) =>
              onChange({ ...value, size }),
            )}
          />
        </Field>
        <Field
          label={t("stage.map.haloWidth")}
          size="dense"
          className="nodrag nopan nowheel"
        >
          <TextInput
            type="number"
            value={value.halo_width}
            min={0}
            max={16}
            step={0.5}
            onChange={clampedNumberChange(0, 16, (halo_width) =>
              onChange({ ...value, halo_width }),
            )}
          />
        </Field>
      </div>
    </div>
  );
}

export function VectorControls({
  value,
  onChange,
}: {
  value: GeoRenderVectorStyle;
  onChange: (value: GeoRenderVectorStyle) => void;
}) {
  return (
    <>
      <FillControls
        title={t("stage.map.fill")}
        value={value.fill}
        onChange={(fill) => onChange({ ...value, fill })}
      />
      <LineControls
        title={t("stage.map.line")}
        value={value.line}
        onChange={(line) => onChange({ ...value, line })}
      />
      <LineControls
        title={t("stage.map.outline")}
        value={value.outline}
        onChange={(outline) => onChange({ ...value, outline })}
      />
      <PointControls
        value={value.point}
        onChange={(point) => onChange({ ...value, point })}
      />
      {value.label ? (
        <div {...stylex.props(s.section)}>
          <LabelControls
            value={value.label}
            onChange={(label) => onChange({ ...value, label })}
          />
          <Button
            size="xs"
            variant="secondary"
            onClick={() => onChange({ ...value, label: null })}
          >
            {t("stage.map.disable")}
          </Button>
        </div>
      ) : (
        <div {...stylex.props(s.section)}>
          <span {...stylex.props(s.sectionTitle)}>{t("stage.map.label")}</span>
          <Button
            size="xs"
            variant="secondary"
            onClick={() =>
              onChange({ ...value, label: { ...DEFAULT_LABEL_STYLE } })
            }
          >
            {t("stage.map.enable")}
          </Button>
        </div>
      )}
    </>
  );
}

export function CategorizedPointControls({
  value,
  onChange,
}: {
  value: GeoRenderCategorizedPointStyle;
  onChange: (value: GeoRenderCategorizedPointStyle) => void;
}) {
  const updateCategory = (
    categoryId: string,
    update: (category: GeoRenderPointCategory) => GeoRenderPointCategory,
  ) => {
    onChange({
      ...value,
      categories: value.categories.map((category) =>
        category.id === categoryId ? update(category) : category,
      ),
    });
  };

  return (
    <>
      <div {...stylex.props(s.section)}>
        <span {...stylex.props(s.sectionTitle)}>
          {t("stage.map.categories", { property: value.category_property })}
        </span>
        <div {...stylex.props(s.categoryList)}>
          {value.categories.map((category) => (
            <div key={category.id} {...stylex.props(s.categoryRow)}>
              <Checkbox
                size="dense"
                className="nodrag nopan nowheel"
                checked={category.point.enabled}
                aria-label={t("stage.map.show", { name: category.title })}
                onCheckedChange={(enabled) =>
                  updateCategory(category.id, (current) => ({
                    ...current,
                    point: {
                      ...current.point,
                      enabled,
                    },
                  }))
                }
              />
              <ColorWell
                size="dense"
                block={false}
                xstyle={s.categoryColor}
                value={category.point.color}
                label={t("stage.map.categoryColor", { name: category.title })}
                onChange={(color) =>
                  updateCategory(category.id, (current) => ({
                    ...current,
                    point: {
                      ...current.point,
                      color,
                    },
                  }))
                }
              />
              <span {...stylex.props(s.categoryText)}>
                <span title={category.title} {...stylex.props(s.categoryTitle)}>
                  {category.title}
                </span>
                <span
                  title={t("stage.map.zoom", {
                    values: category.values.join(", "),
                    min: category.min_zoom,
                    max: category.max_zoom,
                  })}
                  {...stylex.props(s.categoryMeta)}
                >
                  {t("stage.map.shortZoom", {
                    values: category.values.join(", "),
                    min: category.min_zoom,
                    max: category.max_zoom,
                  })}
                </span>
              </span>
              <input
                type="number"
                value={category.point.radius}
                min={0}
                max={128}
                step={0.5}
                aria-label={t("stage.map.categoryRadius", {
                  name: category.title,
                })}
                title={t("stage.map.pointRadius")}
                {...stylex.props(s.categoryRadius)}
                onChange={(event) => {
                  const radius = Number(event.currentTarget.value);
                  if (!Number.isFinite(radius)) return;
                  updateCategory(category.id, (current) => ({
                    ...current,
                    point: {
                      ...current.point,
                      radius: Math.max(0, Math.min(128, radius)),
                    },
                  }));
                }}
              />
            </div>
          ))}
        </div>
      </div>
      {value.label ? (
        <div {...stylex.props(s.section)}>
          <LabelControls
            value={value.label}
            onChange={(label) => onChange({ ...value, label })}
          />
          <Button
            size="xs"
            variant="secondary"
            onClick={() => onChange({ ...value, label: null })}
          >
            {t("stage.map.disable")}
          </Button>
        </div>
      ) : (
        <div {...stylex.props(s.section)}>
          <span {...stylex.props(s.sectionTitle)}>{t("stage.map.label")}</span>
          <Button
            size="xs"
            variant="secondary"
            onClick={() =>
              onChange({ ...value, label: { ...DEFAULT_LABEL_STYLE } })
            }
          >
            {t("stage.map.enable")}
          </Button>
        </div>
      )}
    </>
  );
}

export function RasterControls({
  value,
  onChange,
}: {
  value: GeoRenderRasterStyle;
  onChange: (value: GeoRenderRasterStyle) => void;
}) {
  return (
    <div {...stylex.props(s.section)}>
      <span {...stylex.props(s.sectionTitle)}>{t("stage.map.raster")}</span>
      <div {...stylex.props(s.controlGrid)}>
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.opacity")}
          value={value.opacity}
          min={0}
          max={1}
          step={0.05}
          onValueChange={(opacity) => onChange({ ...value, opacity })}
        />
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.brightnessMin")}
          value={value.brightness_min}
          min={0}
          max={value.brightness_max}
          step={0.05}
          onValueChange={(brightness_min) =>
            onChange({ ...value, brightness_min })
          }
        />
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.brightnessMax")}
          value={value.brightness_max}
          min={value.brightness_min}
          max={1}
          step={0.05}
          onValueChange={(brightness_max) =>
            onChange({ ...value, brightness_max })
          }
        />
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.contrast")}
          value={value.contrast}
          min={-1}
          max={1}
          step={0.05}
          onValueChange={(contrast) => onChange({ ...value, contrast })}
        />
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.saturation")}
          value={value.saturation}
          min={-1}
          max={1}
          step={0.05}
          onValueChange={(saturation) => onChange({ ...value, saturation })}
        />
        <Slider
          size="dense"
          className="nodrag nopan nowheel"
          xstyle={s.controlWide}
          label={t("stage.map.hue")}
          value={value.hue}
          min={0}
          max={359}
          step={1}
          onValueChange={(hue) => onChange({ ...value, hue })}
        />
        <Field
          label={t("stage.map.resampling")}
          size="dense"
          xstyle={s.controlWide}
          className="nodrag nopan nowheel"
        >
          <Select
            value={value.resampling}
            options={[
              { value: "linear", label: t("stage.map.linear") },
              { value: "nearest", label: t("stage.map.nearest") },
            ]}
            onValueChange={(resampling) =>
              onChange({
                ...value,
                resampling: resampling as "linear" | "nearest",
              })
            }
          />
        </Field>
      </div>
    </div>
  );
}
