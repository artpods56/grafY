"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { LocateFixed, Plus, Trash2 } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { ColorWell } from "@/components/ui/color-field";
import { Field, TextArea, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select, type SelectOption } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Switch } from "@/components/ui/switch";
import type { NodeSpec, Port } from "@/lib/api";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  formatArtifactTypeContract,
  formatArtifactTypeTooltip,
  type ArtifactTypeCatalog,
} from "../../artifacts/artifact-type-label";
import { usePaneChrome } from "../../artifacts/presentation/pane-chrome-context";
import { CellVaultCredential } from "../../cell-canvas/cards/CellVaultCredential";
import type {
  CellSecretInputSpec,
  ServicePortPrompt,
} from "../../cell-canvas/cell-contracts";
import { createUuid } from "../../authoring/uuid";
import {
  buildDefaultForField,
  evaluateVisibleWhen,
  fieldDisplayTitle,
  visibleSchemaFields,
  type ConnectedInputPortMap,
  type ObjectListSchemaField,
  type ObjectSchemaField,
  type PrimitiveListSchemaField,
  type ScalarSchemaField,
  type SchemaField,
  type StringListSchemaField,
} from "../../config-ui/config-schema";
import type { FieldOptionsSource } from "../../config-ui/field-option-cache";
import { useDependentFields } from "../../config-ui/useDependentFields";
import { operatorFields } from "../../config-ui/operator-fields";
import { ColumnPickerField } from "../../config-ui/ColumnPickerField";
import { CommitOnBlur } from "../../config-ui/CommitOnBlur";
import type { BuilderEditorProps } from "../../config-ui/schema-builder-editor";
import { SchemaBuilderFields } from "../../config-ui/LazySchemaBuilderFields";
import {
  SchemaArrayPickerField,
  PortMultiPickerField,
} from "../../config-ui/SchemaFieldPicker";
import {
  needsReviewSample,
  suggestDecisionColumnPatch,
  type PortTableSource,
  type TableColumnFetchScope,
} from "../../config-ui/table-columns";
import { usePortSchemaFields } from "../../config-ui/usePortSchemaFields";
import { usePortTableColumns } from "../../config-ui/usePortTableColumns";
import {
  PaneRunStatusControl,
  type PaneRunProgress,
  type PaneRunState,
} from "./PaneRunStatusControl";

// --- Props -------------------------------------------------------------------

/** What feeds one input port: an upstream step, a card on the canvas, or an origin. */
export interface NodeConfigInputSource {
  readonly kind: "step" | "card" | "origin";
  /** The step's or card's title, or the origin's name (a Library file). */
  readonly title: string;
}

/** What one output port holds after the node's latest run. */
export interface NodeConfigOutputState {
  readonly available: boolean;
  /** One line about the result: `145 pages`, `3 tables`. */
  readonly summary?: string | null;
}

export interface NodeConfigPaneProps {
  readonly spec: NodeSpec;
  /** The node's name, shown when the pane is drawn outside a `PaneShell`. */
  readonly title: string;
  /** The catalog that names artifact types; `null` reads back full identities. */
  readonly registry?: {
    readonly artifact_types: NonNullable<ArtifactTypeCatalog>;
  } | null;

  readonly config: Readonly<Record<string, unknown>>;
  readonly canEdit: boolean;
  readonly onConfigChange: (fieldName: string, value: unknown) => void;
  /**
   * Applies several config fields in one update (used by 1-click Auto-fill on
   * `table.apply_decisions`). Falls back to calling `onConfigChange` per key.
   */
  readonly onConfigPatch?: (patch: Record<string, unknown>) => void;
  /**
   * Upstream table sources keyed by input port name, for fields declaring
   * `x-grafy-column-from-port`.
   */
  readonly portTableSources?: Readonly<Record<string, PortTableSource>>;
  /** Workspace/graph scope used to fetch upstream table column schemas. */
  readonly tableColumnScope?: TableColumnFetchScope | null;
  /**
   * What each input port receives, by port name: drives `visibleWhen`, and marks
   * a setting whose `config.<field>` port is wired as driven by that port.
   */
  readonly connectedConfigPorts?: ConnectedInputPortMap;

  /** The source wired into each input port, by port name. Absent: not connected. */
  readonly inputSources?: Readonly<Record<string, NodeConfigInputSource>>;
  readonly onOpenInputBeside?: (portName: string) => void;
  /** Unconnected required service inputs, keyed by port name. */
  readonly servicePortPrompts?: Readonly<Record<string, ServicePortPrompt>>;
  readonly onPickServiceEngine?: (portName: string) => void;

  readonly fieldOptions?: FieldOptionsSource;
  readonly vaultCredentials?: readonly CellSecretInputSpec[];

  readonly outputStates?: Readonly<Record<string, NodeConfigOutputState>>;
  readonly onOpenOutputBeside?: (portName: string) => void;

  readonly nodeId?: string;
  readonly runState: PaneRunState;
  readonly progress?: PaneRunProgress | null;
  readonly canStartRun: boolean;
  readonly canCancelRun: boolean;
  readonly onRunNode?: () => void;
  readonly onCancelRun?: () => void;
  /** The failure in a person's words (`readFailureCopy`), when the last run failed. */
  readonly failureMessage?: string | null;

  readonly onShowOnCanvas?: () => void;
  /**
   * Opens the decision queue of a `table.apply_decisions` step, so the person
   * can read the records instead of only their settings. Absent elsewhere.
   */
  readonly onOpenDecisionQueue?: () => void;
  /**
   * How many decisions Review has saved into a `table.apply_decisions` step's
   * `decisions` table, when known. Absent or `null`: not counted.
   */
  readonly decisionsSavedCount?: number | null;
}

// --- Styles ------------------------------------------------------------------

const s = stylex.create({
  scroller: {
    height: "100%",
    overflowY: "auto",
    overflowX: "hidden",
    overscrollBehavior: "contain",
    backgroundColor: tokens.colorSurface,
  },
  column: {
    boxSizing: "border-box",
    maxWidth: 720,
    marginInline: "auto",
    paddingInline: {
      default: tokens.space6,
      "@media (max-width: 620px)": tokens.space4,
    },
    paddingBottom: tokens.space6,
    fontSize: {
      default: tokens.fontSizeMd,
      "@media (max-width: 620px)": tokens.fontSizeBase,
    },
    lineHeight: tokens.lineHeightBody,
    color: tokens.colorText,
  },
  // Outside a pane there is no header to publish into: the title and the run
  // control take the first row of the document instead.
  standaloneHead: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minHeight: 36,
    paddingTop: tokens.space3,
  },
  standaloneTitle: {
    flex: "1 1 auto",
    minWidth: 0,
    margin: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeBase,
    fontWeight: 600,
  },
  standaloneTools: {
    display: "flex",
    alignItems: "center",
    gap: 2,
    flexShrink: 0,
  },
  lead: {
    margin: 0,
    paddingTop: tokens.space5,
    color: tokens.colorMuted,
    maxWidth: "62ch",
  },
  notice: {
    marginTop: tokens.space4,
  },
  section: {
    paddingTop: tokens.space5,
    paddingBottom: tokens.space1,
  },
  sectionRule: {
    marginTop: tokens.space5,
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  sectionHead: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space2,
    marginBottom: tokens.space3,
  },
  sectionTitle: {
    margin: 0,
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    letterSpacing: "0.02em",
    color: tokens.colorText,
  },
  sectionCount: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
  },
  sectionAction: {
    marginLeft: "auto",
    flexShrink: 0,
  },
  groupTitle: {
    margin: 0,
    marginTop: tokens.space4,
    marginBottom: tokens.space2,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorMuted,
  },
  list: {
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  // A port is a row of the document: what it is on the left, what to do on the right.
  portRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: tokens.space3,
    paddingBlock: 10,
    borderTopWidth: { default: 1, ":first-child": 0 },
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  portMain: {
    display: "grid",
    gap: 2,
    minWidth: 0,
  },
  portTitleLine: {
    display: "flex",
    alignItems: "baseline",
    gap: tokens.space2,
    minWidth: 0,
  },
  portTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontWeight: 500,
  },
  // Etched captions instead of badges: small, quiet, in line with the text.
  caption: {
    flexShrink: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
  },
  captionWarning: {
    color: tokens.colorWarning,
  },
  portType: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  connection: {
    display: "flex",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  connectionName: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: tokens.colorText,
  },
  // A port-style mark: filled when something flows in, a ring when nothing does.
  mark: {
    flexShrink: 0,
    width: 7,
    height: 7,
    borderRadius: "50%",
  },
  markOn: {
    backgroundColor: tokens.colorSuccess,
  },
  markOrigin: {
    backgroundColor: tokens.colorAccent,
  },
  markOff: {
    boxShadow: `inset 0 0 0 1.5px ${tokens.colorBorderStrong}`,
  },
  markWarning: {
    boxShadow: `inset 0 0 0 1.5px ${tokens.colorWarning}`,
  },
  portActions: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
  },
  credentials: {
    display: "grid",
    gap: tokens.space4,
  },
  settings: {
    display: "grid",
    gap: tokens.space4,
  },
  settingRow: {
    display: "grid",
    gap: 6,
    minWidth: 0,
  },
  settingHead: {
    display: "flex",
    alignItems: "baseline",
    justifyContent: "space-between",
    gap: tokens.space2,
    minWidth: 0,
  },
  settingLabel: {
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    color: tokens.colorText,
  },
  settingNote: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  settingError: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorDanger,
  },
  inline: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    minWidth: 0,
  },
  tuple: {
    display: "grid",
    gridAutoFlow: "column",
    gridAutoColumns: "minmax(0, 1fr)",
    gap: tokens.space2,
  },
  hex: {
    fontFamily: tokens.fontMono,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  advanced: {
    marginTop: tokens.space2,
  },
  advancedSummary: {
    cursor: "pointer",
    paddingBlock: tokens.space1,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: { default: tokens.colorMuted, ":hover": tokens.colorText },
  },
  advancedBody: {
    display: "grid",
    gap: tokens.space4,
    paddingTop: tokens.space3,
  },
  empty: {
    margin: 0,
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
  },
  // --- Object list (array of objects, e.g. table.filter's conditions) ---
  objectList: {
    display: "grid",
    gap: tokens.space3,
    minWidth: 0,
  },
  objectListItem: {
    display: "grid",
    gap: tokens.space3,
    minWidth: 0,
    boxSizing: "border-box",
    padding: tokens.space3,
    borderRadius: tokens.radiusMd,
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurfaceRaised,
  },
  objectListItemHead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
    minWidth: 0,
  },
  objectListItemTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
  },
  objectListFields: {
    display: "grid",
    gap: tokens.space3,
    minWidth: 0,
  },
  objectListAdd: {
    display: "flex",
    alignItems: "center",
  },
  primitiveListRow: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 2fr) minmax(0, 3fr)",
    gap: tokens.space2,
    minWidth: 0,
  },
});

// --- Keys --------------------------------------------------------------------

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Keeps keys pressed on a control in the form away from the workbench: Delete,
 * `F` and Space on a field, a switch or a segment never reach the canvas or the
 * stage. Escape still closes what it closes, and a shortcut chord pressed on a
 * button (⌘K) still reaches the workbench.
 */
function isolateFormKeys(event: React.KeyboardEvent<HTMLElement>) {
  if (event.target === event.currentTarget) return;
  if (event.key === "Escape") return;
  if ((event.metaKey || event.ctrlKey) && !isEditableTarget(event.target)) {
    return;
  }
  event.stopPropagation();
}

// --- Drafts ------------------------------------------------------------------

function sameValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

/**
 * The text a control shows for a value it cannot always hold mid-edit (`1.`, a
 * half-typed list, unfinished JSON). The draft stands while the stored value is
 * the one it last committed; a change from anywhere else replaces it.
 */
function useDraftText(value: unknown, format: (value: unknown) => string) {
  const [draft, setDraft] = React.useState<{
    text: string;
    base: unknown;
  } | null>(null);
  const text =
    draft !== null && sameValue(draft.base, value) ? draft.text : format(value);
  const update = React.useCallback((next: string, base: unknown) => {
    setDraft({ text: next, base });
  }, []);
  return [text, update] as const;
}

// --- Settings controls ---------------------------------------------------------

interface SettingControlProps {
  field: SchemaField;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
}

function enumOptions(field: SchemaField, saved?: unknown): SelectOption[] {
  const options: SelectOption[] = (field.enumValues ?? []).map((value) => ({
    value: String(value),
    label: field.enumLabels?.[String(value)] ?? String(value),
  }));
  if (
    field.enumFromOption &&
    typeof saved === "string" &&
    !field.enumValues?.includes(saved)
  ) {
    options.unshift({
      value: saved,
      label: `Saved value: ${field.enumLabels?.[saved] ?? saved}`,
      disabled: true,
    });
  }
  return field.nullable ? [{ value: "", label: "None" }, ...options] : options;
}

function enumValueFor(field: SchemaField, raw: string): unknown {
  if (raw === "" && field.nullable) return null;
  return field.enumValues?.find((value) => String(value) === raw) ?? raw;
}

function formatNumber(value: unknown, offset: number): string {
  return typeof value === "number" && Number.isFinite(value)
    ? String(value + offset)
    : "";
}

function NumberInput({
  value,
  integer,
  offset = 0,
  nullable,
  disabled,
  onChange,
  "aria-label": ariaLabel,
}: {
  value: unknown;
  integer: boolean;
  offset?: number;
  nullable: boolean;
  disabled: boolean;
  onChange: (value: number | null) => void;
  "aria-label"?: string;
}) {
  const [text, setText] = useDraftText(value, (current) =>
    formatNumber(current, offset),
  );
  return (
    <TextInput
      type="text"
      inputMode={integer ? "numeric" : "decimal"}
      value={text}
      readOnly={disabled}
      aria-readonly={disabled || undefined}
      aria-label={ariaLabel}
      onChange={(event: React.ChangeEvent<HTMLInputElement>) => {
        const next = event.currentTarget.value;
        const trimmed = next.trim();
        if (trimmed === "") {
          if (nullable) {
            setText(next, null);
            onChange(null);
          } else {
            setText(next, value);
          }
          return;
        }
        const parsed = Number(trimmed);
        const valid =
          Number.isFinite(parsed) && (!integer || Number.isInteger(parsed));
        if (!valid) {
          setText(next, value);
          return;
        }
        const stored = parsed - offset;
        setText(next, stored);
        onChange(stored);
      }}
    />
  );
}

function StringListControl({
  value,
  disabled,
  onChange,
}: Omit<SettingControlProps, "field">) {
  const [text, setText] = useDraftText(value, (current) =>
    Array.isArray(current) ? current.map(String).join("\n") : "",
  );
  return (
    <TextArea
      value={text}
      rows={4}
      readOnly={disabled}
      placeholder="One per line"
      onChange={(event) => {
        const next = event.currentTarget.value;
        const items = next
          .split("\n")
          .map((line) => line.trim())
          .filter((line) => line !== "");
        setText(next, items);
        onChange(items);
      }}
    />
  );
}

function formatJson(value: unknown): string {
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return "";
  }
}

function JsonControl({
  value,
  disabled,
  onChange,
  onInvalid,
}: Omit<SettingControlProps, "field"> & {
  onInvalid: (invalid: boolean) => void;
}) {
  const [text, setText] = useDraftText(value, formatJson);
  return (
    <TextArea
      mono
      value={text}
      rows={Math.min(14, Math.max(4, text.split("\n").length))}
      readOnly={disabled}
      spellCheck={false}
      onChange={(event) => {
        const next = event.currentTarget.value;
        try {
          const parsed: unknown = JSON.parse(next);
          setText(next, parsed);
          onInvalid(false);
          onChange(parsed);
        } catch {
          setText(next, value);
          onInvalid(true);
        }
      }}
    />
  );
}

function isBoundedNumber(field: ScalarSchemaField): boolean {
  return (
    field.minimum !== undefined &&
    field.maximum !== undefined &&
    field.maximum > field.minimum
  );
}

/** A fractional value between two bounds reads best on a track (opacity, temperature). */
function wantsSlider(field: ScalarSchemaField): boolean {
  if (field.widget === "slider") return isBoundedNumber(field);
  return field.type === "number" && isBoundedNumber(field);
}

function sliderStep(field: ScalarSchemaField): number {
  if (field.type === "integer") return 1;
  const span = (field.maximum ?? 1) - (field.minimum ?? 0);
  return span <= 1 ? 0.01 : span <= 10 ? 0.1 : 1;
}

function PortColumnSettingRow({
  field,
  value,
  disabled,
  aside,
  source,
  scope,
  onChange,
}: {
  field: ScalarSchemaField | StringListSchemaField;
  value: unknown;
  disabled: boolean;
  aside: React.ReactNode;
  source: PortTableSource | undefined;
  scope: TableColumnFetchScope | null;
  onChange: (value: unknown) => void;
}) {
  const columnFromPort = field.columnFromPort!;
  const state = usePortTableColumns(source, scope);
  const title = fieldDisplayTitle(field);
  if (field.type === "string-list") {
    return (
      <div data-config-field={field.name}>
        <PortMultiPickerField
          size="md"
          title={title}
          label={title}
          labelAside={aside}
          description={field.description ?? undefined}
          value={value}
          readOnly={disabled}
          state={state}
          onChange={onChange}
        />
      </div>
    );
  }
  return (
    <div data-config-field={field.name}>
      <ColumnPickerField
        size="md"
        title={title}
        label={title}
        labelAside={aside}
        description={field.description ?? undefined}
        value={value}
        nullable={field.nullable}
        placeholder={
          typeof field.examples?.[0] === "string"
            ? field.examples[0]
            : typeof field.defaultValue === "string"
              ? field.defaultValue
              : undefined
        }
        minLength={field.minLength}
        maxLength={field.maxLength}
        readOnly={disabled}
        valueTypes={columnFromPort.valueTypes}
        state={state}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * A list of the connected answer format, chosen at reading scale: the same
 * picker the canvas card draws, at the pane's comfortable size.
 */
function PortSchemaArraySettingRow({
  field,
  value,
  disabled,
  aside,
  source,
  scope,
  onChange,
}: {
  field: ScalarSchemaField;
  value: unknown;
  disabled: boolean;
  aside: React.ReactNode;
  source: PortTableSource | undefined;
  scope: TableColumnFetchScope | null;
  onChange: (value: unknown) => void;
}) {
  const spec = field.schemaFieldFromPort!;
  const state = usePortSchemaFields(source, scope);
  const title = fieldDisplayTitle(field);
  return (
    <div data-config-field={field.name}>
      <SchemaArrayPickerField
        size="md"
        title={title}
        label={title}
        labelAside={aside}
        description={field.description ?? undefined}
        value={value}
        noneLabel={spec.noneLabel}
        readOnly={disabled}
        state={state}
        onChange={onChange}
      />
    </div>
  );
}

/**
 * The fields beside a list in the connected answer format, chosen as many at
 * a time, at the pane's comfortable size.
 */
function PortSchemaRepeatableSettingRow({
  field,
  value,
  disabled,
  aside,
  source,
  scope,
  onChange,
}: {
  field: SchemaField;
  value: unknown;
  disabled: boolean;
  aside: React.ReactNode;
  source: PortTableSource | undefined;
  scope: TableColumnFetchScope | null;
  onChange: (value: unknown) => void;
}) {
  const state = usePortSchemaFields(source, scope);
  const title = fieldDisplayTitle(field);
  return (
    <div data-config-field={field.name}>
      <PortMultiPickerField
        size="md"
        title={title}
        label={title}
        labelAside={aside}
        description={field.description ?? undefined}
        value={value}
        readOnly={disabled}
        state={state}
        onChange={(next) => onChange(next)}
      />
    </div>
  );
}

// --- Object list (array of objects) -------------------------------------------

function record(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return null;
  }
  return value as Record<string, unknown>;
}

/** The items of an object-list field, each a record; a missing value builds the schema default. */
function objectListItems(
  field: ObjectListSchemaField,
  value: unknown,
): Record<string, unknown>[] {
  const source = Array.isArray(value)
    ? value
    : buildDefaultForField(field, { generateId: createUuid });
  return (Array.isArray(source) ? source : []).map(
    (item) => record(item) ?? {},
  );
}

/** "GeoPointCategory" → "Category": the noun a list adds one of. */
function objectListItemNoun(field: ObjectListSchemaField): string {
  if (!/^(?:[A-Z][a-z0-9]+){2,}$/.test(field.itemTitle)) return field.itemTitle;
  return field.itemTitle.match(/[A-Z][a-z0-9]+$/)?.[0] ?? field.itemTitle;
}

type PrimitiveValue = string | number | boolean;
type PrimitiveKind = "number" | "text" | "boolean";

const PRIMITIVE_KIND_LABEL: Record<PrimitiveKind, string> = {
  number: "Numbers",
  text: "Text",
  boolean: "Booleans",
};

function primitiveKinds(field: PrimitiveListSchemaField): PrimitiveKind[] {
  const allowed = new Set(field.allowedTypes);
  const kinds: PrimitiveKind[] = [];
  if (allowed.has("number") || allowed.has("integer")) kinds.push("number");
  if (allowed.has("string")) kinds.push("text");
  if (allowed.has("boolean")) kinds.push("boolean");
  return kinds;
}

function primitiveKindOf(
  values: readonly PrimitiveValue[],
  kinds: readonly PrimitiveKind[],
): PrimitiveKind {
  const fallback = kinds[0] ?? "text";
  if (!values.length) return fallback;
  if (values.every((value) => typeof value === "number")) return "number";
  if (values.every((value) => typeof value === "boolean")) return "boolean";
  return kinds.includes("text") ? "text" : fallback;
}

function parsePrimitiveDraft(
  draft: string,
  kind: PrimitiveKind,
  field: PrimitiveListSchemaField,
): PrimitiveValue[] | null {
  const parts = draft
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const values: PrimitiveValue[] = [];
  for (const part of parts) {
    if (kind === "text") {
      values.push(part);
      continue;
    }
    if (kind === "boolean") {
      const normalized = part.toLowerCase();
      if (normalized !== "true" && normalized !== "false") return null;
      values.push(normalized === "true");
      continue;
    }
    const num = Number(part);
    if (!Number.isFinite(num)) return null;
    if (!field.allowedTypes.includes("number") && !Number.isInteger(num)) {
      return null;
    }
    values.push(num);
  }
  if (values.length < (field.minItems ?? 0)) return null;
  if (field.maxItems !== undefined && values.length > field.maxItems) {
    return null;
  }
  return values;
}

function primitiveValues(value: unknown): PrimitiveValue[] {
  if (!Array.isArray(value)) return [];
  return value.filter(
    (item): item is PrimitiveValue =>
      typeof item === "string" ||
      typeof item === "boolean" ||
      (typeof item === "number" && Number.isFinite(item)),
  );
}

/**
 * Typed values as one comma-separated line at the pane's reading scale: the
 * draft stays local while the person types, and only a list of the chosen
 * kind is committed. Committing requires a real edit since the last sync or
 * commit — focusing and blurring an untouched input never re-parses the
 * draft, so comma-containing or mixed-type values are not rewritten — and a
 * read-only input never commits at all.
 */
function PrimitiveListControl({
  field,
  value,
  disabled,
  onChange,
}: {
  field: PrimitiveListSchemaField;
  value: unknown;
  disabled: boolean;
  onChange: (value: unknown) => void;
}) {
  const title = fieldDisplayTitle(field);
  const kinds = primitiveKinds(field);
  const values = primitiveValues(
    Array.isArray(value) ? value : buildDefaultForField(field),
  );
  const signature = JSON.stringify(values);
  const [synced, setSynced] = React.useState(signature);
  const [draft, setDraft] = React.useState(() => values.join(", "));
  const [kind, setKind] = React.useState(() => primitiveKindOf(values, kinds));
  const [invalid, setInvalid] = React.useState(false);
  const [dirty, setDirty] = React.useState(false);
  if (synced !== signature) {
    setSynced(signature);
    setDraft(values.join(", "));
    setKind(primitiveKindOf(values, kinds));
    setInvalid(false);
    setDirty(false);
  }
  const commit = (
    nextDraft: string,
    nextKind: PrimitiveKind,
    force = false,
  ) => {
    if (disabled) return;
    if (!force && !dirty) return;
    const parsed = parsePrimitiveDraft(nextDraft, nextKind, field);
    if (!parsed) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDirty(false);
    if (JSON.stringify(parsed) !== signature) onChange(parsed);
  };
  const input = (
    <TextInput
      value={draft}
      readOnly={disabled}
      aria-invalid={invalid || undefined}
      aria-label={title}
      placeholder={
        kind === "number" ? "1, 2, 3" : kind === "boolean" ? "true" : "a, b"
      }
      onChange={(event) => {
        setDraft(event.currentTarget.value);
        setDirty(true);
        setInvalid(false);
      }}
      onBlur={() => commit(draft, kind)}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          commit(draft, kind);
        }
      }}
    />
  );
  return (
    <div {...stylex.props(s.settingRow)}>
      <div {...stylex.props(s.settingHead)}>
        <span {...stylex.props(s.settingLabel)}>{title}</span>
      </div>
      {kinds.length > 1 ? (
        <div {...stylex.props(s.primitiveListRow)}>
          <Select
            size="md"
            aria-label={`${title} value type`}
            value={kind}
            options={kinds.map((option) => ({
              value: option,
              label: PRIMITIVE_KIND_LABEL[option],
            }))}
            disabled={disabled}
            onValueChange={(next) => {
              const nextKind = next as PrimitiveKind;
              setKind(nextKind);
              // Reinterpreting the draft as another type is an explicit edit.
              commit(draft, nextKind, true);
            }}
          />
          {input}
        </div>
      ) : (
        input
      )}
      {invalid ? (
        <p {...stylex.props(s.settingError)}>
          Enter comma-separated values of the selected type.
        </p>
      ) : null}
      {field.description ? (
        <p {...stylex.props(s.settingNote)}>{field.description}</p>
      ) : null}
    </div>
  );
}

/**
 * A column picker inside an object-list item. Like `PortColumnSettingRow` but
 * without its own `data-config-field` wrapper: the parent `NestedFieldRow`
 * already marks the item path.
 */
function NestedColumnPickerRow({
  field,
  value,
  disabled,
  source,
  scope,
  onChange,
}: {
  field: ScalarSchemaField | StringListSchemaField;
  value: unknown;
  disabled: boolean;
  source: PortTableSource | undefined;
  scope: TableColumnFetchScope | null;
  onChange: (value: unknown) => void;
}) {
  const columnFromPort = field.columnFromPort!;
  const state = usePortTableColumns(source, scope);
  const title = fieldDisplayTitle(field);
  if (field.type === "string-list") {
    return (
      <PortMultiPickerField
        size="md"
        title={title}
        label={title}
        description={field.description ?? undefined}
        value={value}
        readOnly={disabled}
        state={state}
        onChange={onChange}
      />
    );
  }
  return (
    <ColumnPickerField
      size="md"
      title={title}
      label={title}
      description={field.description ?? undefined}
      value={value}
      nullable={field.nullable}
      placeholder={
        typeof field.examples?.[0] === "string"
          ? field.examples[0]
          : typeof field.defaultValue === "string"
            ? field.defaultValue
            : undefined
      }
      minLength={field.minLength}
      maxLength={field.maxLength}
      readOnly={disabled}
      valueTypes={columnFromPort.valueTypes}
      state={state}
      onChange={onChange}
    />
  );
}

/**
 * One field inside an object-list item, at the pane's reading scale. Unlike
 * the top-level `SettingRow`, `visibleWhen` reads the item's own sibling
 * values, and the data attribute carries the item path (`conditions.0.column`).
 */
function NestedFieldRow({
  field,
  value,
  path,
  disabled,
  portTableSources,
  tableColumnScope,
  onChange,
}: {
  field: SchemaField;
  value: unknown;
  path: string;
  disabled: boolean;
  portTableSources?: Readonly<Record<string, PortTableSource>>;
  tableColumnScope?: TableColumnFetchScope | null;
  onChange: (value: unknown) => void;
}) {
  const labelId = React.useId();
  const title = fieldDisplayTitle(field);
  const description = field.description ?? undefined;
  const marker = { "data-config-field": path };

  // Column picker: the field names a column of the table on an input port.
  if (
    (field.type === "string" || field.type === "string-list") &&
    field.columnFromPort !== undefined &&
    !field.enumValues?.length
  ) {
    const columnFromPort = field.columnFromPort;
    const source = portTableSources?.[columnFromPort.port];
    return (
      <div {...marker}>
        <NestedColumnPickerRow
          field={field}
          value={value}
          disabled={disabled}
          source={source}
          scope={tableColumnScope ?? null}
          onChange={onChange}
        />
      </div>
    );
  }

  // Switch: its own label, the note under it.
  if (field.type === "boolean") {
    return (
      <div {...marker} {...stylex.props(s.settingRow)}>
        <div {...stylex.props(s.settingHead)}>
          <Switch
            size="sm"
            label={title}
            checked={value === true}
            disabled={disabled}
            onCheckedChange={(checked) => onChange(checked)}
          />
        </div>
        {description ? (
          <p {...stylex.props(s.settingNote)}>{description}</p>
        ) : null}
      </div>
    );
  }

  // Segmented enum.
  if (field.enumValues?.length && field.widget === "segmented") {
    const options = enumOptions(field).map((option) => ({
      value: option.value,
      label: option.label,
    }));
    return (
      <div {...marker} {...stylex.props(s.settingRow)}>
        <div {...stylex.props(s.settingHead)}>
          <span id={labelId} {...stylex.props(s.settingLabel)}>
            {title}
          </span>
        </div>
        <SegmentedControl
          aria-label={title}
          size="sm"
          value={value == null ? "" : String(value)}
          options={options}
          disabled={disabled}
          onValueChange={(next) => onChange(enumValueFor(field, next))}
        />
        {description ? (
          <p {...stylex.props(s.settingNote)}>{description}</p>
        ) : null}
      </div>
    );
  }

  // Primitive list (comma-separated typed values).
  if (field.type === "primitive-list") {
    return (
      <div {...marker}>
        <PrimitiveListControl
          field={field}
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      </div>
    );
  }

  // Everything else is a labelled field.
  let control: React.ReactNode;
  switch (field.type) {
    case "string":
    case "number":
    case "integer": {
      if (field.enumValues?.length) {
        control = (
          <Select
            size="md"
            block
            value={value == null ? (field.nullable ? "" : null) : String(value)}
            options={enumOptions(field, value)}
            placeholder="Choose…"
            disabled={disabled}
            onValueChange={(next) => onChange(enumValueFor(field, next))}
          />
        );
      } else if (field.type === "string") {
        const multiline =
          field.widget === "textarea" || field.format === "textarea";
        const text = typeof value === "string" ? value : "";
        control = multiline ? (
          <TextArea
            value={text}
            rows={3}
            readOnly={disabled}
            placeholder={
              typeof field.examples?.[0] === "string"
                ? field.examples[0]
                : undefined
            }
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        ) : (
          <TextInput
            value={text}
            readOnly={disabled}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
              onChange(event.currentTarget.value)
            }
          />
        );
      } else {
        control = (
          <NumberInput
            value={value}
            integer={field.type === "integer"}
            offset={field.widget === "one-based-integer" ? 1 : 0}
            nullable={field.nullable}
            disabled={disabled}
            onChange={onChange}
          />
        );
      }
      break;
    }
    case "string-list":
      control = (
        <StringListControl
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      );
      break;
    default:
      control = (
        <JsonControl
          value={value}
          disabled={disabled}
          onChange={onChange}
          onInvalid={() => {}}
        />
      );
  }

  return (
    <div {...marker}>
      <Field label={title} description={description}>
        {control}
      </Field>
    </div>
  );
}

/**
 * An array of objects (e.g. `table.filter@1`'s `conditions`), each item drawn
 * as a card with its own header, remove button, and nested fields. New items
 * start from the item fields' defaults plus any const and auto-id fields.
 */
function ObjectListControl({
  field,
  value,
  disabled,
  portTableSources,
  tableColumnScope,
  connectedConfigPorts,
  onChange,
}: {
  field: ObjectListSchemaField;
  value: unknown;
  disabled: boolean;
  portTableSources?: Readonly<Record<string, PortTableSource>>;
  tableColumnScope?: TableColumnFetchScope | null;
  connectedConfigPorts?: ConnectedInputPortMap;
  onChange: (value: unknown) => void;
}) {
  const title = fieldDisplayTitle(field);
  const noun = objectListItemNoun(field);
  const items = objectListItems(field, value);
  const canAdd =
    !disabled &&
    (field.maxItems === undefined || items.length < field.maxItems);
  const canRemove = !disabled && items.length > (field.minItems ?? 0);

  const commitItem = (index: number, name: string, next: unknown) =>
    onChange(
      items.map((item, itemIndex) =>
        itemIndex === index
          ? { ...field.itemConstFields, ...item, [name]: next }
          : item,
      ),
    );

  const addItem = () => {
    const shape: ObjectSchemaField = {
      type: "object",
      name: field.name,
      title: noun,
      required: true,
      nullable: false,
      fields: field.itemFields,
      ...(field.itemConstFields ? { constFields: field.itemConstFields } : {}),
      ...(field.itemAutoIdFields
        ? { autoIdFields: field.itemAutoIdFields }
        : {}),
    };
    const next =
      record(
        buildDefaultForField(shape, {
          index: items.length,
          generateId: createUuid,
        }),
      ) ?? {};
    onChange([...items, next]);
  };

  const removeItem = (index: number) =>
    onChange(items.filter((_, itemIndex) => itemIndex !== index));

  return (
    <div data-config-field={field.name} {...stylex.props(s.settingRow)}>
      <div {...stylex.props(s.settingHead)}>
        <span {...stylex.props(s.settingLabel)}>{title}</span>
        <span {...stylex.props(s.sectionCount)}>{items.length}</span>
      </div>
      {field.description ? (
        <p {...stylex.props(s.settingNote)}>{field.description}</p>
      ) : null}
      <div {...stylex.props(s.objectList)}>
        {items.map((item, index) => {
          const itemName = `${noun} ${index + 1}`;
          const itemPath = `${field.name}.${index}`;
          const defaults = Object.fromEntries(
            field.itemFields.map((child) => [child.name, child.defaultValue]),
          );
          const visibleFields = field.itemFields.filter(
            (child) =>
              !child.visibleWhen ||
              evaluateVisibleWhen(
                child.visibleWhen,
                {
                  config: item,
                  connectedPorts: connectedConfigPorts,
                },
                defaults,
              ),
          );
          return (
            <div
              key={typeof item.id === "string" ? item.id : index}
              role="group"
              aria-label={itemName}
              data-config-item={itemPath}
              {...stylex.props(s.objectListItem)}
            >
              <div {...stylex.props(s.objectListItemHead)}>
                <span {...stylex.props(s.objectListItemTitle)}>{itemName}</span>
                <IconButton
                  size="xs"
                  variant="ghost"
                  label={`Remove ${itemName.toLowerCase()}`}
                  disabled={!canRemove}
                  onClick={() => removeItem(index)}
                >
                  <Trash2 size={13} aria-hidden="true" />
                </IconButton>
              </div>
              <div {...stylex.props(s.objectListFields)}>
                {visibleFields.map((child) => (
                  <NestedFieldRow
                    key={child.name}
                    field={child}
                    value={item[child.name] ?? child.defaultValue}
                    path={`${itemPath}.${child.name}`}
                    disabled={disabled}
                    portTableSources={portTableSources}
                    tableColumnScope={tableColumnScope}
                    onChange={(next) => commitItem(index, child.name, next)}
                  />
                ))}
              </div>
            </div>
          );
        })}
        <div {...stylex.props(s.objectListAdd)}>
          <Button
            size="xs"
            variant="secondary"
            disabled={!canAdd}
            onClick={addItem}
          >
            <Plus size={13} aria-hidden="true" />
            Add {noun.toLowerCase()}
          </Button>
        </div>
      </div>
    </div>
  );
}

/**
 * 1-click Auto-fill button for `table.apply_decisions` settings when the wired
 * `items` table schema is ready and at least one column field is still blank.
 */
function DecisionAutoFillButton({
  source,
  scope,
  config,
  onApply,
}: {
  source: PortTableSource | undefined;
  scope: TableColumnFetchScope | null;
  config: Readonly<Record<string, unknown>>;
  onApply: (patch: Record<string, string>) => void;
}) {
  const state = usePortTableColumns(source, scope, needsReviewSample(config));
  const patch = React.useMemo(() => {
    if (state.status !== "ready") return null;
    const next = suggestDecisionColumnPatch(
      state.columns,
      config,
      state.sampleRows,
      source?.kind === "edge" ? source.review : undefined,
    );
    return Object.keys(next).length > 0 ? next : null;
  }, [state, config, source]);
  if (!patch) return null;
  return (
    <Button
      size="xs"
      variant="secondary"
      data-decision-auto-fill=""
      onClick={() => onApply(patch)}
    >
      Auto-fill columns
    </Button>
  );
}

/**
 * One setting at reading scale. `labelId` names a control that does not take a
 * `<label>` (a switch, a segment group); text controls sit in a kit `Field`.
 */
function SettingRow({
  builder,
  field,
  value,
  disabled,
  driven,
  portTableSources,
  tableColumnScope,
  connectedConfigPorts,
  onChange,
}: SettingControlProps & {
  builder?: BuilderEditorProps;
  driven: boolean;
  portTableSources?: Readonly<Record<string, PortTableSource>>;
  tableColumnScope?: TableColumnFetchScope | null;
  connectedConfigPorts?: ConnectedInputPortMap;
}) {
  const labelId = React.useId();
  const [jsonInvalid, setJsonInvalid] = React.useState(false);
  const [openNotes, setOpenNotes] = React.useState<readonly string[]>([]);
  const title = fieldDisplayTitle(field);
  const aside = driven ? (
    <span data-config-driven="" {...stylex.props(s.caption)}>
      Driven by input port
    </span>
  ) : null;
  const description = field.description ?? undefined;
  const marker = { "data-config-field": field.name };

  if (
    (field.type === "string" || field.type === "string-list") &&
    field.columnFromPort !== undefined &&
    !field.enumValues?.length
  ) {
    return (
      <PortColumnSettingRow
        field={field}
        value={value}
        disabled={disabled}
        aside={aside}
        source={portTableSources?.[field.columnFromPort.port]}
        scope={tableColumnScope ?? null}
        onChange={onChange}
      />
    );
  }

  if (
    field.type === "string" &&
    field.schemaFieldFromPort?.kind === "array" &&
    !field.enumValues?.length
  ) {
    return (
      <PortSchemaArraySettingRow
        field={field}
        value={value}
        disabled={disabled}
        aside={aside}
        source={portTableSources?.[field.schemaFieldFromPort.port]}
        scope={tableColumnScope ?? null}
        onChange={onChange}
      />
    );
  }

  if (
    field.type === "string-list" &&
    field.schemaFieldFromPort?.kind === "repeatable"
  ) {
    return (
      <PortSchemaRepeatableSettingRow
        field={field}
        value={value}
        disabled={disabled}
        aside={aside}
        source={portTableSources?.[field.schemaFieldFromPort.port]}
        scope={tableColumnScope ?? null}
        onChange={onChange}
      />
    );
  }

  // Object list: an array of objects, each drawn as a card of nested fields.
  if (field.type === "object-list" && field.widget !== "schema-fields") {
    return (
      <ObjectListControl
        field={field}
        value={value}
        disabled={disabled}
        portTableSources={portTableSources}
        tableColumnScope={tableColumnScope}
        connectedConfigPorts={connectedConfigPorts}
        onChange={onChange}
      />
    );
  }

  // Switch: its own label, the note under it.
  if (field.type === "boolean") {
    return (
      <div {...marker} {...stylex.props(s.settingRow)}>
        <div {...stylex.props(s.settingHead)}>
          <Switch
            size="sm"
            label={title}
            checked={value === true}
            disabled={disabled}
            onCheckedChange={(checked) => onChange(checked)}
          />
          {aside}
        </div>
        {description ? (
          <p {...stylex.props(s.settingNote)}>{description}</p>
        ) : null}
      </div>
    );
  }

  if (field.type === "string" && field.widget === "color") {
    const hex = typeof value === "string" ? value : "#000000";
    return (
      <div {...marker} {...stylex.props(s.settingRow)}>
        <div {...stylex.props(s.settingHead)}>
          <span id={labelId} {...stylex.props(s.settingLabel)}>
            {title}
          </span>
          {aside}
        </div>
        <div {...stylex.props(s.inline)}>
          <ColorWell
            size="md"
            block={false}
            label={title}
            value={hex}
            disabled={disabled}
            onChange={(next) => onChange(next)}
          />
          <span {...stylex.props(s.hex)}>{hex}</span>
        </div>
        {description ? (
          <p {...stylex.props(s.settingNote)}>{description}</p>
        ) : null}
      </div>
    );
  }

  if (field.enumValues?.length && field.widget === "segmented") {
    const options = enumOptions(field).map((option) => ({
      value: option.value,
      label: option.label,
    }));
    return (
      <div {...marker} {...stylex.props(s.settingRow)}>
        <div {...stylex.props(s.settingHead)}>
          <span id={labelId} {...stylex.props(s.settingLabel)}>
            {title}
          </span>
          {aside}
        </div>
        <SegmentedControl
          aria-label={title}
          size="sm"
          value={value == null ? "" : String(value)}
          options={options}
          disabled={disabled}
          onValueChange={(next) => onChange(enumValueFor(field, next))}
        />
        {description ? (
          <p {...stylex.props(s.settingNote)}>{description}</p>
        ) : null}
      </div>
    );
  }

  if (
    (field.type === "number" || field.type === "integer") &&
    !field.enumValues?.length &&
    wantsSlider(field)
  ) {
    const min = field.minimum ?? 0;
    const max = field.maximum ?? 1;
    const current =
      typeof value === "number" ? Math.min(max, Math.max(min, value)) : min;
    return (
      <div {...marker} {...stylex.props(s.settingRow)}>
        {aside ? <div {...stylex.props(s.settingHead)}>{aside}</div> : null}
        <Slider
          label={title}
          value={current}
          min={min}
          max={max}
          step={sliderStep(field)}
          disabled={disabled}
          onValueChange={(next) => onChange(next)}
        />
        {description ? (
          <p {...stylex.props(s.settingNote)}>{description}</p>
        ) : null}
      </div>
    );
  }

  if (field.widget === "schema-fields") {
    return (
      <div {...marker} {...stylex.props(s.settingRow)}>
        <div {...stylex.props(s.settingHead)}>
          <span {...stylex.props(s.settingLabel)}>{title}</span>
        </div>
        <SchemaBuilderFields
          builder={builder}
          dense={false}
          title={title}
          value={value}
          disabled={disabled}
          isNoteOpen={(id) => openNotes.includes(id)}
          onNoteOpenChange={(id, open) =>
            setOpenNotes(
              open
                ? [...openNotes, id]
                : openNotes.filter((other) => other !== id),
            )
          }
          onChange={onChange}
        />
      </div>
    );
  }

  // Everything else is a labelled field.
  let control: React.ReactNode;
  let error: string | null = null;
  switch (field.type) {
    case "string":
    case "number":
    case "integer": {
      if (field.enumValues?.length) {
        control = (
          <Select
            size="md"
            block
            value={value == null ? (field.nullable ? "" : null) : String(value)}
            options={enumOptions(field, value)}
            placeholder="Choose…"
            disabled={disabled}
            onValueChange={(next) => onChange(enumValueFor(field, next))}
          />
        );
      } else if (field.type === "string") {
        const multiline =
          field.widget === "textarea" || field.format === "textarea";
        const text = typeof value === "string" ? value : "";
        control = multiline ? (
          <TextArea
            value={text}
            rows={5}
            readOnly={disabled}
            placeholder={
              typeof field.examples?.[0] === "string"
                ? field.examples[0]
                : undefined
            }
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        ) : (
          <TextInput
            value={text}
            readOnly={disabled}
            onChange={(event: React.ChangeEvent<HTMLInputElement>) =>
              onChange(event.currentTarget.value)
            }
          />
        );
      } else {
        control = (
          <NumberInput
            value={value}
            integer={field.type === "integer"}
            offset={field.widget === "one-based-integer" ? 1 : 0}
            nullable={field.nullable}
            disabled={disabled}
            onChange={onChange}
          />
        );
      }
      break;
    }
    case "number-tuple": {
      const values = Array.isArray(value) ? value : [];
      control = (
        <div role="group" aria-labelledby={labelId} {...stylex.props(s.tuple)}>
          {field.items.map((item, index) => (
            <NumberInput
              key={item.title}
              aria-label={item.title}
              value={values[index]}
              integer={item.type === "integer"}
              nullable={false}
              disabled={disabled}
              onChange={(next) => {
                const updated = field.items.map((_, i) =>
                  i === index ? next : (values[i] ?? null),
                );
                onChange(updated);
              }}
            />
          ))}
        </div>
      );
      break;
    }
    case "string-list":
      control = (
        <StringListControl
          value={value}
          disabled={disabled}
          onChange={onChange}
        />
      );
      break;
    default:
      error = jsonInvalid
        ? "Not valid JSON yet; the last valid value is kept."
        : null;
      control = (
        <JsonControl
          value={value}
          disabled={disabled}
          onChange={onChange}
          onInvalid={setJsonInvalid}
        />
      );
  }

  if (field.type === "number-tuple") {
    return (
      <div {...marker} {...stylex.props(s.settingRow)}>
        <div {...stylex.props(s.settingHead)}>
          <span id={labelId} {...stylex.props(s.settingLabel)}>
            {title}
          </span>
          {aside}
        </div>
        {control}
        {description ? (
          <p {...stylex.props(s.settingNote)}>{description}</p>
        ) : null}
      </div>
    );
  }

  return (
    <div {...marker}>
      <Field
        label={title}
        aside={aside}
        description={description}
        error={error}
      >
        {control}
      </Field>
    </div>
  );
}

// --- Ports -------------------------------------------------------------------

function portTitle(port: Port): string {
  return port.title?.trim() || port.name.replaceAll("_", " ");
}

function portTypeLabel(port: Port, catalog: ArtifactTypeCatalog) {
  if (port.kind === "service") return { label: "Engine", tooltip: undefined };
  if (!port.artifact_type) return { label: "Any artifact", tooltip: undefined };
  const many = port.shape === "many";
  return {
    label: formatArtifactTypeContract(port.artifact_type, catalog, many),
    tooltip: formatArtifactTypeTooltip(port.artifact_type),
  };
}

const SOURCE_CAPTION = {
  step: "From step",
  card: "From card",
  origin: "Origin",
} as const satisfies Record<NodeConfigInputSource["kind"], string>;

/**
 * The `decisions` port of `table.apply_decisions`: Review writes its table and
 * attaches it as a cardless origin on the first save, so nobody wires it.
 */
function isReviewDecisionsPort(spec: NodeSpec, port: Port): boolean {
  return (
    spec.operator_id === "table.apply_decisions" && port.name === "decisions"
  );
}

/** What an input row says about its connection. */
function portConnectionCopy(
  source: NodeConfigInputSource | undefined,
  prompt: ServicePortPrompt | undefined,
  reviewDecisions: boolean,
  decisionsSavedCount: number | null | undefined,
): { caption: string | null; name: string | null } {
  if (reviewDecisions) {
    if (!source) return { caption: "Auto-created on first save", name: null };
    if (source.kind === "origin") {
      if (decisionsSavedCount != null && decisionsSavedCount > 0) {
        const noun = decisionsSavedCount === 1 ? "decision" : "decisions";
        return {
          caption: "Auto-managed",
          name: `${decisionsSavedCount} ${noun} saved`,
        };
      }
      return { caption: "Auto-managed", name: "Saved in Review" };
    }
  }
  if (source)
    return { caption: SOURCE_CAPTION[source.kind], name: source.title };
  if (prompt?.mode === "empty") return { caption: prompt.label, name: null };
  return { caption: "Not connected", name: null };
}

function InputRow({
  port,
  catalog,
  source,
  prompt,
  reviewDecisions,
  decisionsSavedCount,
  onOpenBeside,
  onPickEngine,
}: {
  port: Port;
  catalog: ArtifactTypeCatalog;
  source: NodeConfigInputSource | undefined;
  prompt: ServicePortPrompt | undefined;
  /** Review attaches this input itself: never a warning, said as optional. */
  reviewDecisions: boolean;
  decisionsSavedCount: number | null | undefined;
  onOpenBeside?: (portName: string) => void;
  onPickEngine?: (portName: string) => void;
}) {
  const type = portTypeLabel(port, catalog);
  const missing = !source && port.required && !reviewDecisions;
  const copy = portConnectionCopy(
    source,
    prompt,
    reviewDecisions,
    decisionsSavedCount,
  );
  return (
    <li data-input-port={port.name} {...stylex.props(s.portRow)}>
      <div {...stylex.props(s.portMain)}>
        <div {...stylex.props(s.portTitleLine)}>
          <span {...stylex.props(s.portTitle)}>{portTitle(port)}</span>
          {reviewDecisions ? (
            <span {...stylex.props(s.caption)}>Optional</span>
          ) : port.required ? (
            <span {...stylex.props(s.caption)}>Required</span>
          ) : null}
        </div>
        <span title={type.tooltip} {...stylex.props(s.portType)}>
          {type.label}
        </span>
        <span
          data-input-connection={source?.kind ?? "none"}
          {...stylex.props(s.connection)}
        >
          <span
            aria-hidden="true"
            {...stylex.props(
              s.mark,
              source?.kind === "origin"
                ? s.markOrigin
                : source
                  ? s.markOn
                  : missing
                    ? s.markWarning
                    : s.markOff,
            )}
          />
          <span {...stylex.props(missing && s.captionWarning)}>
            {copy.caption}
          </span>
          {copy.name ? (
            <span {...stylex.props(s.connectionName)}>{copy.name}</span>
          ) : null}
        </span>
      </div>
      <div {...stylex.props(s.portActions)}>
        {!source && prompt?.mode === "pick" && onPickEngine ? (
          <Button
            size="xs"
            variant="secondary"
            title={prompt.title}
            onClick={() => onPickEngine(port.name)}
          >
            {prompt.label}
          </Button>
        ) : null}
        {source && port.kind === "artifact" && onOpenBeside ? (
          <Button
            size="xs"
            variant="ghost"
            aria-label={`Open beside, ${portTitle(port)}`}
            onClick={() => onOpenBeside(port.name)}
          >
            Open beside
          </Button>
        ) : null}
      </div>
    </li>
  );
}

function OutputRow({
  port,
  catalog,
  state,
  onOpenBeside,
}: {
  port: Port;
  catalog: ArtifactTypeCatalog;
  state: NodeConfigOutputState | undefined;
  onOpenBeside?: (portName: string) => void;
}) {
  const type = portTypeLabel(port, catalog);
  const available = state?.available ?? false;
  return (
    <li data-output-port={port.name} {...stylex.props(s.portRow)}>
      <div {...stylex.props(s.portMain)}>
        <span {...stylex.props(s.portTitle)}>{portTitle(port)}</span>
        <span title={type.tooltip} {...stylex.props(s.portType)}>
          {type.label}
        </span>
        <span
          data-output-available={available ? "true" : "false"}
          {...stylex.props(s.connection)}
        >
          <span
            aria-hidden="true"
            {...stylex.props(s.mark, available ? s.markOn : s.markOff)}
          />
          <span {...stylex.props(available && s.connectionName)}>
            {available
              ? state?.summary?.trim() || "Result ready"
              : "No result yet"}
          </span>
        </span>
      </div>
      {onOpenBeside ? (
        <div {...stylex.props(s.portActions)}>
          <Button
            size="xs"
            variant="secondary"
            aria-label={`Open beside, ${portTitle(port)}`}
            onClick={() => onOpenBeside(port.name)}
          >
            Open beside
          </Button>
        </div>
      ) : null}
    </li>
  );
}

// --- Sections ----------------------------------------------------------------

function Section({
  title,
  count,
  action,
  first,
  children,
}: {
  title: string;
  count?: number;
  action?: React.ReactNode;
  first: boolean;
  children: React.ReactNode;
}) {
  const id = React.useId();
  return (
    <section
      aria-labelledby={id}
      data-config-section={title.toLowerCase()}
      {...stylex.props(s.section, !first && s.sectionRule)}
    >
      <div {...stylex.props(s.sectionHead)}>
        <h3 id={id} {...stylex.props(s.sectionTitle)}>
          {title}
        </h3>
        {count !== undefined ? (
          <span {...stylex.props(s.sectionCount)}>{count}</span>
        ) : null}
        {action ? <div {...stylex.props(s.sectionAction)}>{action}</div> : null}
      </div>
      {children}
    </section>
  );
}

/** The `config.<field>` port that can feed a setting, if the node declares one. */
function configPortFor(spec: NodeSpec, fieldName: string): Port | undefined {
  for (const port of spec.config_input_ports ?? []) {
    if (port.config_field === fieldName) return port;
  }
  for (const port of spec.inputs) {
    if (port.config_field === fieldName) return port;
  }
  return undefined;
}

function isDriven(
  spec: NodeSpec,
  fieldName: string,
  ports: ConnectedInputPortMap | undefined,
): boolean {
  if (!ports) return false;
  const port = configPortFor(spec, fieldName);
  const name = port?.name ?? `config.${fieldName}`;
  return ports[name]?.connected === true;
}

/** Fields in the order a person reads them: ungrouped first, then each group. */
function groupFields(
  fields: readonly SchemaField[],
): { group: string | null; fields: SchemaField[] }[] {
  const groups = new Map<string | null, SchemaField[]>([[null, []]]);
  for (const field of fields) {
    const key = field.group ?? null;
    const bucket = groups.get(key);
    if (bucket) bucket.push(field);
    else groups.set(key, [field]);
  }
  return [...groups.entries()]
    .filter(([, bucket]) => bucket.length > 0)
    .map(([group, bucket]) => ({ group, fields: bucket }));
}

// --- Pane --------------------------------------------------------------------

/**
 * A node's configuration as a document: what flows in, which key it runs with,
 * its settings, and what it makes, at reading scale in a 720px column. Inside a
 * `PaneShell` the run control and "Show on canvas" go to the pane header;
 * outside one they head the document.
 */
export function NodeConfigPane(props: NodeConfigPaneProps) {
  const {
    spec,
    title,
    registry,
    config,
    canEdit,
    onConfigChange,
    onConfigPatch,
    portTableSources,
    tableColumnScope,
    connectedConfigPorts,
    inputSources,
    onOpenInputBeside,
    servicePortPrompts,
    onPickServiceEngine,
    vaultCredentials,
    outputStates,
    onOpenOutputBeside,
    nodeId,
    runState,
    progress,
    canStartRun,
    canCancelRun,
    onRunNode,
    onCancelRun,
    failureMessage,
    onShowOnCanvas,
    onOpenDecisionQueue,
    decisionsSavedCount,
  } = props;
  const catalog = registry?.artifact_types ?? null;

  const runVisible = runState !== "fresh" && runState !== "idle";
  const headerTools = React.useMemo(() => {
    if (!runVisible && !onShowOnCanvas && !onOpenDecisionQueue) {
      return undefined;
    }
    return (
      <>
        {onOpenDecisionQueue ? (
          <Button
            size="xs"
            variant="secondary"
            data-open-decision-queue=""
            onClick={onOpenDecisionQueue}
          >
            Review decisions
          </Button>
        ) : null}
        <PaneRunStatusControl
          nodeId={nodeId}
          state={runState}
          progress={progress}
          canStartRun={canStartRun}
          canCancelRun={canCancelRun}
          onRunNode={onRunNode}
          onCancelRun={onCancelRun}
          runLabel="Run step"
        />
        {onShowOnCanvas ? (
          <IconButton
            label="Show on canvas"
            size="sm"
            variant="ghost"
            onClick={onShowOnCanvas}
          >
            <LocateFixed size={15} aria-hidden="true" />
          </IconButton>
        ) : null}
      </>
    );
  }, [
    runVisible,
    nodeId,
    runState,
    progress,
    canStartRun,
    canCancelRun,
    onRunNode,
    onCancelRun,
    onShowOnCanvas,
    onOpenDecisionQueue,
  ]);
  const slots = React.useMemo(() => ({ headerTools }), [headerTools]);
  const hosted = usePaneChrome(slots);

  const inputs = spec.inputs.filter((port) => !port.config_field);
  const visible = React.useMemo(
    () =>
      visibleSchemaFields(operatorFields(spec, connectedConfigPorts, "pane"), {
        config,
        connectedPorts: connectedConfigPorts,
      }),
    [spec, config, connectedConfigPorts],
  );
  const dependent = useDependentFields(
    visible,
    config,
    props.fieldOptions,
    canEdit ? onConfigChange : undefined,
  );
  const fields = visible
    .map(dependent.resolve)
    .filter((field) => field !== null);
  const basicFields = fields.filter((field) => !field.advanced);
  const advancedFields = fields.filter((field) => field.advanced);
  const credentials = vaultCredentials ?? [];

  const failure =
    failureMessage?.trim() ||
    (runState === "failed" ? "This step failed on its last run." : null);

  const applyPatch = React.useCallback(
    (patch: Record<string, unknown>) => {
      if (onConfigPatch) {
        onConfigPatch(patch);
        return;
      }
      for (const [fieldName, nextValue] of Object.entries(patch)) {
        onConfigChange(fieldName, nextValue);
      }
    },
    [onConfigChange, onConfigPatch],
  );

  const renderField = (field: SchemaField) => {
    const driven = isDriven(spec, field.name, connectedConfigPorts);
    const currentValue = config[field.name] ?? field.defaultValue;
    if (field.widget === "schema-fields") {
      // SchemaBuilderFields buffers per-field text drafts itself and applies
      // them against the latest stored list so collaborator edits are kept.
      return (
        <SettingRow
          builder={{ config, onApply: applyPatch }}
          key={field.name}
          field={field}
          value={currentValue}
          driven={driven}
          disabled={!canEdit || driven}
          portTableSources={portTableSources}
          tableColumnScope={tableColumnScope}
          connectedConfigPorts={connectedConfigPorts}
          onChange={(value) => dependent.change(field.name, value)}
        />
      );
    }
    return (
      <CommitOnBlur
        key={field.name}
        value={currentValue}
        onChange={(value) => dependent.change(field.name, value)}
      >
        {(value, change) => (
          <SettingRow
            field={field}
            value={value}
            driven={driven}
            disabled={!canEdit || driven}
            portTableSources={portTableSources}
            tableColumnScope={tableColumnScope}
            connectedConfigPorts={connectedConfigPorts}
            onChange={change}
          />
        )}
      </CommitOnBlur>
    );
  };

  let sectionIndex = 0;
  const nextFirst = () => sectionIndex++ === 0;

  return (
    <div
      data-node-config-pane={spec.operator_id}
      data-node-config-readonly={canEdit ? undefined : "true"}
      onKeyDown={isolateFormKeys}
      {...stylex.props(s.scroller)}
    >
      <div {...stylex.props(s.column)}>
        {!hosted ? (
          <div {...stylex.props(s.standaloneHead)}>
            <h2 {...stylex.props(s.standaloneTitle)}>{title}</h2>
            {headerTools ? (
              <div {...stylex.props(s.standaloneTools)}>{headerTools}</div>
            ) : null}
          </div>
        ) : null}

        {failure ? (
          <Notice tone="danger" xstyle={s.notice}>
            {failure}
          </Notice>
        ) : null}

        {spec.description.trim() ? (
          <p {...stylex.props(s.lead)}>{spec.description}</p>
        ) : null}

        {inputs.length > 0 ? (
          <Section title="Inputs" count={inputs.length} first={nextFirst()}>
            <ul {...stylex.props(s.list)}>
              {inputs.map((port) => (
                <InputRow
                  key={port.name}
                  port={port}
                  catalog={catalog}
                  source={inputSources?.[port.name]}
                  prompt={servicePortPrompts?.[port.name]}
                  reviewDecisions={isReviewDecisionsPort(spec, port)}
                  decisionsSavedCount={decisionsSavedCount}
                  onOpenBeside={onOpenInputBeside}
                  onPickEngine={onPickServiceEngine}
                />
              ))}
            </ul>
          </Section>
        ) : null}

        {credentials.length > 0 ? (
          <Section title="Credentials" first={nextFirst()}>
            <div {...stylex.props(s.credentials)}>
              {credentials.map((input) => (
                <CellVaultCredential
                  key={input.name}
                  input={input}
                  heading={credentials.length > 1}
                />
              ))}
            </div>
          </Section>
        ) : null}

        {fields.length > 0 ? (
          <Section
            title="Settings"
            action={
              spec.operator_id === "table.apply_decisions" &&
              canEdit &&
              portTableSources?.items ? (
                <DecisionAutoFillButton
                  source={portTableSources.items}
                  scope={tableColumnScope ?? null}
                  config={config}
                  onApply={applyPatch}
                />
              ) : null
            }
            first={nextFirst()}
          >
            <div {...stylex.props(s.settings)}>
              {groupFields(basicFields).map(({ group, fields: grouped }) =>
                group === null ? (
                  grouped.map(renderField)
                ) : (
                  <div
                    key={`group:${group}`}
                    role="group"
                    aria-label={group}
                    {...stylex.props(s.settings)}
                  >
                    <h4 {...stylex.props(s.groupTitle)}>{group}</h4>
                    {grouped.map(renderField)}
                  </div>
                ),
              )}
            </div>
            {advancedFields.length > 0 ? (
              <details {...stylex.props(s.advanced)}>
                <summary {...stylex.props(s.advancedSummary)}>
                  Advanced settings ({advancedFields.length})
                </summary>
                <div {...stylex.props(s.advancedBody)}>
                  {advancedFields.map(renderField)}
                </div>
              </details>
            ) : null}
          </Section>
        ) : null}

        {spec.outputs.length > 0 ? (
          <Section
            title="Outputs"
            count={spec.outputs.length}
            first={nextFirst()}
          >
            <ul {...stylex.props(s.list)}>
              {spec.outputs.map((port) => (
                <OutputRow
                  key={port.name}
                  port={port}
                  catalog={catalog}
                  state={outputStates?.[port.name]}
                  onOpenBeside={onOpenOutputBeside}
                />
              ))}
            </ul>
          </Section>
        ) : null}
      </div>
    </div>
  );
}
