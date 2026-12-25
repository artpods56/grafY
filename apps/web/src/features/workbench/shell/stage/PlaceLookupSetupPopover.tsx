"use client";

/**
 * Review's **Look up places** setup: which lookup follows the record, which
 * columns it reads, which maps show its pins, and whether it searches each
 * record or waits for a request. Choosing GeoNames or SGKP creates a sibling
 * tool Graph (ADR 0032), so the Graph under review gains no step and no edge.
 * Reopened for an open lookup, it can also say which answer columns hold the
 * place name and its point.
 *
 * The form keeps its own draft and hands one value to `onEnable`; the review
 * owns everything that follows.
 */

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Popover } from "@base-ui/react/popover";
import { ChevronDown, ChevronRight, MapPinned } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { phoneTouch } from "@/components/ui/touch-target";
import { Select, type SelectOption } from "@/components/ui/select";
import { layers } from "@/lib/stylex/layers.stylex";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  DEPLOYMENT_DEFAULT_ACCOUNT,
  GEONAMES_DEFAULT_RADIUS_KM,
  type GeoNamesAccounts,
  type SgkpMatchMode,
  type SgkpScope,
} from "../../authoring/place-lookup-graph";

/** The Graph this setup would create, in place of an existing tool's key. */
export const NEW_GEONAMES_TOOL = ":new-geonames";
/** The SGKP Graph this setup would create. */
export const NEW_SGKP_TOOL = ":new-sgkp";
/** The record's own label, in place of a column id. */
export const RECORD_LABEL_COLUMN = ":record-label";
/** An output role left to detection, in place of a column id. */
const AUTO_COLUMN = ":auto";
/** SGKP's radius left unset, in place of a number of kilometres. */
const ANY_DISTANCE = ":any";

export const PLACE_LOOKUP_RADII_KM = [5, 10, 25, 50] as const;
export const SGKP_RADII_KM = [5, 10, 25, 50, 100] as const;

const SGKP_SCOPE_OPTIONS: readonly { value: SgkpScope; label: string }[] = [
  { value: "headwords", label: "Headwords" },
  { value: "everywhere", label: "Everywhere" },
  { value: "powiat_name", label: "Powiat name" },
  { value: "powiat_id", label: "Powiat ID" },
];

const SGKP_MATCH_OPTIONS: readonly { value: SgkpMatchMode; label: string }[] = [
  { value: "contains", label: "Contains" },
  { value: "exact", label: "Exact" },
  { value: "starts_with", label: "Starts with" },
  { value: "regex", label: "Pattern" },
];

/** The answer columns a person can name, and the role each one plays. */
const OUTPUT_ROLES = [
  { field: "outputLabelColumn", detected: "labelColumn", label: "Label" },
  { field: "outputLonColumn", detected: "lonColumn", label: "Longitude" },
  { field: "outputLatColumn", detected: "latColumn", label: "Latitude" },
  { field: "outputIdColumn", detected: "idColumn", label: "ID" },
] as const;

export type PlaceLookupNear = "original" | "none" | "columns";
export type PlaceLookupMode = "follow" | "manual";

/** An existing Project tool that answers with place candidates. */
export interface PlaceLookupToolOption {
  readonly key: string;
  readonly title: string;
  /** The sibling Graph it lives in; `null` for the Graph under review. */
  readonly graphId: string | null;
  /** `null` calls the sibling Graph's public interface. */
  readonly nodeId: string | null;
}

export interface PlaceLookupColumn {
  readonly id: string;
  readonly title: string;
}

export interface PlaceLookupMap {
  readonly id: string;
  readonly title: string;
}

export interface PlaceLookupSetupValue {
  /** `NEW_GEONAMES_TOOL`, `NEW_SGKP_TOOL` or a `PlaceLookupToolOption.key`. */
  readonly toolKey: string;
  /** A credential id, `DEPLOYMENT_DEFAULT_ACCOUNT`, or `null` for none chosen. */
  readonly account: string | null;
  /** A column id, or `RECORD_LABEL_COLUMN`. */
  readonly nameColumn: string;
  readonly near: PlaceLookupNear;
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
  /** GeoNames' search radius. */
  readonly radiusKm: number;
  readonly sgkpScope: SgkpScope;
  readonly sgkpMatchMode: SgkpMatchMode;
  /** SGKP's search radius; `null` searches at any distance. */
  readonly sgkpRadiusKm: number | null;
  readonly mode: PlaceLookupMode;
  readonly targetMapPaneIds: readonly string[];
  /** The answer columns read as each role; `null` detects them by name. */
  readonly outputIdColumn: string | null;
  readonly outputLabelColumn: string | null;
  readonly outputLonColumn: string | null;
  readonly outputLatColumn: string | null;
}

/** Which answer columns detection picks for each role, overrides aside. */
export interface PlaceLookupDetectedColumns {
  readonly idColumn?: string | null;
  readonly labelColumn?: string | null;
  readonly lonColumn?: string | null;
  readonly latColumn?: string | null;
}

export interface PlaceLookupSetupDefaults {
  readonly canCreateGeoNames: boolean;
  /** SGKP needs no API key, so this asks only whether a Graph can be added. */
  readonly canCreateSgkp?: boolean;
  readonly tools: readonly PlaceLookupToolOption[];
  readonly accounts: GeoNamesAccounts;
  readonly labelColumn: string | null;
  /** The queue's own longitude and latitude columns, when it pins records. */
  readonly lonColumn: string | null;
  readonly latColumn: string | null;
  readonly maps: readonly PlaceLookupMap[];
  /** The companion map, which a single lookup should mark by default. */
  readonly primaryMapId: string | null;
  /** The pane being adjusted, when the setup reopens for one. */
  readonly current?: {
    readonly toolKey: string;
    readonly paused: boolean;
    readonly nameColumn: string | null;
    readonly lonColumn: string | null;
    readonly latColumn: string | null;
    readonly targetMapPaneIds: readonly string[] | null;
    readonly outputIdColumn?: string | null;
    readonly outputLabelColumn?: string | null;
    readonly outputLonColumn?: string | null;
    readonly outputLatColumn?: string | null;
  } | null;
  /** The open pane's answer columns, once it has answered with a table. */
  readonly outputColumns?: readonly PlaceLookupColumn[];
  readonly detectedOutputColumns?: PlaceLookupDetectedColumns;
}

/** True for a tool this setup would create rather than reuse. */
export function isNewPlaceLookupTool(toolKey: string): boolean {
  return toolKey === NEW_GEONAMES_TOOL || toolKey === NEW_SGKP_TOOL;
}

/** The tool a new setup starts from: GeoNames, else SGKP, else the first. */
function initialToolKey(defaults: PlaceLookupSetupDefaults): string {
  if (defaults.current) return defaults.current.toolKey;
  if (defaults.canCreateGeoNames) return NEW_GEONAMES_TOOL;
  if (defaults.canCreateSgkp) return NEW_SGKP_TOOL;
  return defaults.tools[0]?.key ?? NEW_GEONAMES_TOOL;
}

/** Which maps a new lookup marks: the only one, else the companion map. */
export function defaultTargetMaps(
  maps: readonly PlaceLookupMap[],
  primaryMapId: string | null,
): string[] {
  if (maps.length === 0) return [];
  if (maps.length === 1) return [maps[0]?.id ?? ""];
  const primary = maps.find((map) => map.id === primaryMapId) ?? maps[0];
  return primary ? [primary.id] : [];
}

/** Where the setup starts: the pane being adjusted, else sensible defaults. */
export function initialPlaceLookupSetup(
  defaults: PlaceLookupSetupDefaults,
): PlaceLookupSetupValue {
  const { current } = defaults;
  const hasPins = defaults.lonColumn !== null && defaults.latColumn !== null;
  const toolKey = initialToolKey(defaults);
  const explicitNear = current?.lonColumn != null && current.latColumn != null;
  let near: PlaceLookupNear = hasPins ? "original" : "none";
  if (explicitNear) near = "columns";
  else if (!hasPins && !isNewPlaceLookupTool(toolKey)) near = "columns";
  return {
    toolKey,
    account: defaults.accounts.initial,
    nameColumn:
      current?.nameColumn ?? defaults.labelColumn ?? RECORD_LABEL_COLUMN,
    near,
    lonColumn: current?.lonColumn ?? defaults.lonColumn,
    latColumn: current?.latColumn ?? defaults.latColumn,
    radiusKm: GEONAMES_DEFAULT_RADIUS_KM,
    sgkpScope: "headwords",
    sgkpMatchMode: "contains",
    sgkpRadiusKm: null,
    mode: current?.paused ? "manual" : "follow",
    targetMapPaneIds:
      current?.targetMapPaneIds ??
      defaultTargetMaps(defaults.maps, defaults.primaryMapId),
    outputIdColumn: current?.outputIdColumn ?? null,
    outputLabelColumn: current?.outputLabelColumn ?? null,
    outputLonColumn: current?.outputLonColumn ?? null,
    outputLatColumn: current?.outputLatColumn ?? null,
  };
}

/**
 * Whether the answer columns can be named: the pane being adjusted has
 * answered with a table, and the setup still points at its tool. Another tool
 * answers with other columns, so its roles start from detection again.
 */
export function canMapOutputColumns(
  value: Pick<PlaceLookupSetupValue, "toolKey">,
  defaults: PlaceLookupSetupDefaults,
): boolean {
  if (!defaults.outputColumns?.length) return false;
  return !defaults.current || defaults.current.toolKey === value.toolKey;
}

/** Why Enable cannot run yet, or `null` when it can. SGKP needs no key. */
export function placeLookupSetupBlocker(
  value: PlaceLookupSetupValue,
  accounts: GeoNamesAccounts,
): string | null {
  if (value.toolKey === NEW_GEONAMES_TOOL && value.account === null) {
    return accounts.credentials.length === 0 && !accounts.hasDeploymentDefault
      ? "Add a GeoNames API key in Settings first."
      : "Choose a GeoNames API key.";
  }
  if (value.near === "columns" && (!value.lonColumn || !value.latColumn))
    return "Choose a longitude and a latitude column.";
  return null;
}

const s = stylex.create({
  positioner: { zIndex: layers.popups },
  popup: {
    width: "min(336px, calc(100vw - 24px))",
    maxHeight: "min(560px, calc(100vh - 48px))",
    overflowY: "auto",
    outline: "none",
  },
  form: {
    display: "grid",
    gap: tokens.space3,
    padding: tokens.space3,
  },
  // The pane's inspector draws its own title and padding.
  formInspector: { padding: 0 },
  heading: {
    margin: 0,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorText,
  },
  grid: {
    display: "grid",
    gridTemplateColumns: "88px minmax(0, 1fr)",
    alignItems: "center",
    columnGap: tokens.space3,
    rowGap: tokens.space2,
  },
  label: {
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  labelTop: { alignSelf: "start", paddingTop: tokens.space1 },
  pair: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)",
    gap: tokens.space2,
  },
  maps: { display: "grid", gap: tokens.space1, minWidth: 0 },
  wide: { gridColumn: "1 / -1" },
  hint: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorMuted,
  },
  error: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorDanger,
  },
  footer: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingTop: tokens.space2,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorBorder,
  },
  spacer: { flex: "1 1 auto" },
});

export interface PlaceLookupSetupFormProps {
  readonly defaults: PlaceLookupSetupDefaults;
  readonly columns: readonly PlaceLookupColumn[];
  /** True while the setup is being applied, e.g. a Graph is being created. */
  readonly busy?: boolean;
  readonly error?: string | null;
  /** `Apply` when adjusting an open lookup, `Enable` for a new one. */
  readonly submitLabel?: string;
  readonly onEnable: (value: PlaceLookupSetupValue) => void;
  readonly onCancel: () => void;
  readonly onOpenInCanvas?: (graphId: string) => void;
  readonly onOpenCredentialSettings?: () => void;
  /**
   * `popover` titles the form itself; `inspector` sits in a lookup pane's
   * settings drawer, which already says what it is.
   */
  readonly variant?: "popover" | "inspector";
  /** Resolve the one-off action from the same input bindings shown in the form. */
  readonly searchOnce?: (value: PlaceLookupSetupValue) => {
    readonly recordLabel: string;
    readonly onSearch: () => void;
  } | null;
}

export function PlaceLookupSetupForm({
  defaults,
  columns,
  busy = false,
  error = null,
  submitLabel = "Enable",
  onEnable,
  onCancel,
  onOpenInCanvas,
  onOpenCredentialSettings,
  variant = "popover",
  searchOnce,
}: PlaceLookupSetupFormProps) {
  const [value, setValue] = React.useState(() =>
    initialPlaceLookupSetup(defaults),
  );
  const id = React.useId();
  const labelId = (field: string) => `${id}-${field}`;
  const set = (patch: Partial<PlaceLookupSetupValue>) =>
    setValue((previous) => ({ ...previous, ...patch }));
  const { accounts, maps, tools } = defaults;
  const creatingGeoNames = value.toolKey === NEW_GEONAMES_TOOL;
  const creatingSgkp = value.toolKey === NEW_SGKP_TOOL;
  const creating = creatingGeoNames || creatingSgkp;
  const mapsOutput = canMapOutputColumns(value, defaults);
  // Collapsed while every role is detected, so the setup stays short; open
  // from the start when the pane already names a column.
  const [outputOpen, setOutputOpen] = React.useState(() =>
    OUTPUT_ROLES.some((role) => defaults.current?.[role.field] != null),
  );
  const chosenTool = tools.find((tool) => tool.key === value.toolKey);
  const hasPins = defaults.lonColumn !== null && defaults.latColumn !== null;

  const toolOptions: SelectOption[] = [
    ...(defaults.canCreateGeoNames
      ? [{ value: NEW_GEONAMES_TOOL, label: "GeoNames (new tool Graph)" }]
      : []),
    ...(defaults.canCreateSgkp
      ? [{ value: NEW_SGKP_TOOL, label: "SGKP (new tool Graph)" }]
      : []),
    ...tools.map((tool) => ({
      value: tool.key,
      label: tool.nodeId === null ? `${tool.title} (Graph)` : tool.title,
    })),
  ];
  const accountOptions: SelectOption[] = [
    ...accounts.credentials.map((credential) => ({
      value: credential.id,
      label: credential.label,
    })),
    ...(accounts.hasDeploymentDefault
      ? [{ value: DEPLOYMENT_DEFAULT_ACCOUNT, label: "Workspace default" }]
      : []),
  ];
  const columnOptions: SelectOption[] = columns.map((column) => ({
    value: column.id,
    label: column.title || column.id,
  }));
  const nameOptions: SelectOption[] =
    defaults.labelColumn === null
      ? [{ value: RECORD_LABEL_COLUMN, label: "Record name" }, ...columnOptions]
      : columnOptions;
  const nearOptions: SelectOption[] = [
    ...(hasPins ? [{ value: "original", label: "Original coordinates" }] : []),
    // Every lookup Graph takes a point, so a record that has one is searched
    // near it: a name-only search is what a table without coordinates gets.
    ...(creating && !hasPins
      ? [{ value: "none", label: "None (name only)" }]
      : []),
    { value: "columns", label: "Longitude and latitude columns" },
  ];
  const near = nearOptions.some((option) => option.value === value.near)
    ? value.near
    : ((nearOptions[0]?.value ?? "columns") as PlaceLookupNear);
  const effective: PlaceLookupSetupValue = mapsOutput
    ? { ...value, near }
    : {
        ...value,
        near,
        outputIdColumn: null,
        outputLabelColumn: null,
        outputLonColumn: null,
        outputLatColumn: null,
      };
  const blocker = placeLookupSetupBlocker(effective, accounts);
  const once = creating || blocker ? null : searchOnce?.(effective);
  const noAccount =
    creatingGeoNames &&
    accounts.credentials.length === 0 &&
    !accounts.hasDeploymentDefault;
  const outputColumnOptions: SelectOption[] = (
    defaults.outputColumns ?? []
  ).map((column) => ({
    value: column.id,
    label:
      column.title && column.title !== column.id
        ? `${column.title} (${column.id})`
        : column.id,
  }));

  return (
    <form
      data-place-lookup-setup={variant}
      aria-labelledby={variant === "popover" ? labelId("heading") : undefined}
      aria-label={variant === "inspector" ? "Lookup settings" : undefined}
      {...stylex.props(s.form, variant === "inspector" && s.formInspector)}
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || blocker) return;
        onEnable(effective);
      }}
    >
      {variant === "popover" ? (
        <h2 id={labelId("heading")} {...stylex.props(s.heading)}>
          Look up places
        </h2>
      ) : null}
      <div {...stylex.props(s.grid)}>
        <span id={labelId("tool")} {...stylex.props(s.label)}>
          Search with
        </span>
        <Select
          size="sm"
          block
          aria-labelledby={labelId("tool")}
          value={value.toolKey}
          options={toolOptions}
          placeholder="No lookup available"
          disabled={busy || toolOptions.length === 0}
          onValueChange={(toolKey) => set({ toolKey })}
        />

        {creatingGeoNames ? (
          <>
            <span id={labelId("account")} {...stylex.props(s.label)}>
              API key
            </span>
            {noAccount ? (
              <p data-place-lookup-no-account="" {...stylex.props(s.hint)}>
                No GeoNames API key yet.
              </p>
            ) : (
              <Select
                size="sm"
                block
                aria-labelledby={labelId("account")}
                value={value.account}
                options={accountOptions}
                placeholder="Choose an API key"
                disabled={busy}
                onValueChange={(account) => set({ account })}
              />
            )}
            {noAccount ? (
              <div {...stylex.props(s.wide)}>
                <Notice
                  action={
                    onOpenCredentialSettings ? (
                      <Button
                        variant="secondary"
                        size="xs"
                        data-place-lookup-settings=""
                        onClick={onOpenCredentialSettings}
                      >
                        Configure in Settings
                      </Button>
                    ) : undefined
                  }
                >
                  Add a GeoNames API key (your GeoNames username) once in
                  Settings.
                </Notice>
              </div>
            ) : null}
          </>
        ) : null}

        <span id={labelId("name")} {...stylex.props(s.label)}>
          Place name
        </span>
        <Select
          size="sm"
          block
          aria-labelledby={labelId("name")}
          value={value.nameColumn}
          options={nameOptions}
          disabled={busy}
          onValueChange={(nameColumn) => set({ nameColumn })}
        />

        <span id={labelId("near")} {...stylex.props(s.label)}>
          Near
        </span>
        <Select
          size="sm"
          block
          aria-labelledby={labelId("near")}
          value={near}
          options={nearOptions}
          disabled={busy}
          onValueChange={(next) => set({ near: next as PlaceLookupNear })}
        />
        {near === "columns" ? (
          <>
            <span aria-hidden="true" />
            <div {...stylex.props(s.pair)}>
              <Select
                size="sm"
                block
                aria-label="Longitude column"
                value={value.lonColumn}
                options={columnOptions}
                placeholder="Longitude"
                disabled={busy}
                onValueChange={(lonColumn) => set({ lonColumn })}
              />
              <Select
                size="sm"
                block
                aria-label="Latitude column"
                value={value.latColumn}
                options={columnOptions}
                placeholder="Latitude"
                disabled={busy}
                onValueChange={(latColumn) => set({ latColumn })}
              />
            </div>
          </>
        ) : null}

        {creatingGeoNames && near !== "none" ? (
          <>
            <span id={labelId("radius")} {...stylex.props(s.label)}>
              Search radius
            </span>
            <Select
              size="sm"
              block
              aria-labelledby={labelId("radius")}
              value={String(value.radiusKm)}
              options={PLACE_LOOKUP_RADII_KM.map((km) => ({
                value: String(km),
                label: `${km} km`,
              }))}
              disabled={busy}
              onValueChange={(radius) => set({ radiusKm: Number(radius) })}
            />
          </>
        ) : null}

        {creatingSgkp ? (
          <>
            <span id={labelId("scope")} {...stylex.props(s.label)}>
              Scope
            </span>
            <Select
              size="sm"
              block
              aria-labelledby={labelId("scope")}
              value={value.sgkpScope}
              options={SGKP_SCOPE_OPTIONS}
              disabled={busy}
              onValueChange={(scope) => set({ sgkpScope: scope as SgkpScope })}
            />
            <span id={labelId("match")} {...stylex.props(s.label)}>
              Match
            </span>
            <Select
              size="sm"
              block
              aria-labelledby={labelId("match")}
              value={value.sgkpMatchMode}
              options={SGKP_MATCH_OPTIONS}
              disabled={busy}
              onValueChange={(matchMode) =>
                set({ sgkpMatchMode: matchMode as SgkpMatchMode })
              }
            />
            {near !== "none" ? (
              <>
                <span id={labelId("radius")} {...stylex.props(s.label)}>
                  Search radius
                </span>
                <Select
                  size="sm"
                  block
                  aria-labelledby={labelId("radius")}
                  value={
                    value.sgkpRadiusKm === null
                      ? ANY_DISTANCE
                      : String(value.sgkpRadiusKm)
                  }
                  options={[
                    { value: ANY_DISTANCE, label: "Any distance" },
                    ...SGKP_RADII_KM.map((km) => ({
                      value: String(km),
                      label: `${km} km`,
                    })),
                  ]}
                  disabled={busy}
                  onValueChange={(radius) =>
                    set({
                      sgkpRadiusKm:
                        radius === ANY_DISTANCE ? null : Number(radius),
                    })
                  }
                />
              </>
            ) : null}
          </>
        ) : null}

        <span id={labelId("mode")} {...stylex.props(s.label)}>
          Mode
        </span>
        <SegmentedControl<PlaceLookupMode>
          size="sm"
          aria-label="Mode"
          value={value.mode}
          disabled={busy}
          options={[
            { value: "follow", label: "Follow record" },
            { value: "manual", label: "On request" },
          ]}
          onValueChange={(mode) => set({ mode })}
        />

        {maps.length > 0 ? (
          <>
            <span id={labelId("maps")} {...stylex.props(s.label, s.labelTop)}>
              Show pins on
            </span>
            <div
              role="group"
              aria-labelledby={labelId("maps")}
              data-place-lookup-maps=""
              {...stylex.props(s.maps)}
            >
              {maps.map((map) => {
                const checked = value.targetMapPaneIds.includes(map.id);
                return (
                  <Checkbox
                    key={map.id}
                    size="sm"
                    label={map.title}
                    checked={checked}
                    disabled={busy}
                    onCheckedChange={(on) =>
                      set({
                        targetMapPaneIds: maps
                          .map((entry) => entry.id)
                          .filter((mapId) =>
                            mapId === map.id
                              ? on
                              : value.targetMapPaneIds.includes(mapId),
                          ),
                      })
                    }
                  />
                );
              })}
            </div>
          </>
        ) : null}

        {mapsOutput ? (
          <>
            <div {...stylex.props(s.wide)}>
              <Button
                variant="ghost"
                size="xs"
                aria-expanded={outputOpen}
                aria-controls={labelId("output")}
                data-place-lookup-output-toggle=""
                disabled={busy}
                onClick={() => setOutputOpen((open) => !open)}
              >
                {outputOpen ? (
                  <ChevronDown size={12} aria-hidden="true" />
                ) : (
                  <ChevronRight size={12} aria-hidden="true" />
                )}
                Output columns
              </Button>
            </div>
            {outputOpen ? (
              <div
                id={labelId("output")}
                data-place-lookup-output=""
                {...stylex.props(s.wide, s.grid)}
              >
                {OUTPUT_ROLES.map((role) => {
                  const detected =
                    defaults.detectedOutputColumns?.[role.detected] ?? null;
                  return (
                    <React.Fragment key={role.field}>
                      <span id={labelId(role.field)} {...stylex.props(s.label)}>
                        {role.label}
                      </span>
                      <Select
                        size="sm"
                        block
                        aria-labelledby={labelId(role.field)}
                        value={value[role.field] ?? AUTO_COLUMN}
                        options={[
                          {
                            value: AUTO_COLUMN,
                            label: detected ? `Auto (${detected})` : "Auto",
                          },
                          ...outputColumnOptions,
                        ]}
                        disabled={busy}
                        onValueChange={(column) =>
                          set({
                            [role.field]:
                              column === AUTO_COLUMN ? null : column,
                          })
                        }
                      />
                    </React.Fragment>
                  );
                })}
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      {value.mode === "follow" && creatingGeoNames ? (
        <p {...stylex.props(s.hint)}>
          GeoNames is searched for each record you move to, until you pause.
        </p>
      ) : null}
      {value.mode === "follow" && creatingSgkp ? (
        <p {...stylex.props(s.hint)}>
          SGKP is searched for each record you move to, until you pause.
        </p>
      ) : null}
      {error ? (
        <p role="alert" data-place-lookup-error="" {...stylex.props(s.error)}>
          {error}
        </p>
      ) : null}

      <div {...stylex.props(s.footer)}>
        {chosenTool?.graphId && onOpenInCanvas ? (
          <Button
            variant="ghost"
            size="xs"
            data-place-lookup-open-canvas=""
            disabled={busy}
            onClick={() => {
              if (chosenTool.graphId) onOpenInCanvas(chosenTool.graphId);
            }}
          >
            Open in Canvas
          </Button>
        ) : null}
        <span {...stylex.props(s.spacer)} />
        <Button variant="ghost" size="xs" disabled={busy} onClick={onCancel}>
          Cancel
        </Button>
        {once ? (
          <Button
            variant="secondary"
            size="xs"
            data-place-lookup-search-once=""
            title={`Search ${chosenTool?.title ?? "this lookup"} for ${once.recordLabel} once, without a pane`}
            disabled={busy}
            onClick={once.onSearch}
          >
            Search once
          </Button>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          size="xs"
          data-place-lookup-enable=""
          disabled={busy || blocker !== null}
          title={blocker ?? undefined}
        >
          {busy ? "Enabling…" : submitLabel}
        </Button>
      </div>
    </form>
  );
}

export interface PlaceLookupSetupPopoverProps extends Omit<
  PlaceLookupSetupFormProps,
  "onCancel"
> {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Changes whenever the setup reopens, so the form starts over. */
  readonly formKey: string;
  /** The phone frame: the trigger is an icon with a touch target. */
  readonly compact?: boolean;
}

/** The header trigger and the popover holding `PlaceLookupSetupForm`. */
export function PlaceLookupSetupPopover({
  open,
  onOpenChange,
  formKey,
  busy,
  compact = false,
  ...form
}: PlaceLookupSetupPopoverProps) {
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        if (!next && busy) return;
        onOpenChange(next);
      }}
    >
      {compact ? (
        <Popover.Trigger
          data-place-lookup-trigger=""
          render={
            <IconButton
              label="Look up places"
              size="sm"
              xstyle={phoneTouch.rail}
            />
          }
        >
          <MapPinned size={15} aria-hidden="true" />
        </Popover.Trigger>
      ) : (
        <Popover.Trigger
          data-place-lookup-trigger=""
          render={
            <Button
              variant="ghost"
              size="xs"
              title="Search a gazetteer for each record's place name"
            />
          }
        >
          <MapPinned size={13} aria-hidden="true" />
          Look up places
        </Popover.Trigger>
      )}
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          {...stylex.props(s.positioner)}
        >
          <Popover.Popup {...stylex.props(overlay.popup, s.popup)}>
            <PlaceLookupSetupForm
              key={formKey}
              busy={busy}
              {...form}
              onCancel={() => onOpenChange(false)}
            />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
