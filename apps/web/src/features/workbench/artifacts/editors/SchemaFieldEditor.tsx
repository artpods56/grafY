"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Plus,
  Trash2,
} from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { TextArea, TextInput } from "@/components/ui/field";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { createUuid } from "../../authoring/uuid";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  SCHEMA_MAX_DEPTH,
  SCHEMA_SCALAR_TYPES,
  hasSchemaChildren,
  isSchemaEditorDirty,
  validateSchemaDraft,
  type SchemaEditorAction,
  type SchemaEditorState,
  type SchemaFieldDraft,
  type SchemaFieldTypeChoice,
} from "./schema-editor-reducer";

const s = stylex.create({
  editor: {
    display: "flex",
    flexDirection: "column",
    gap: "5px",
    minHeight: 0,
    minWidth: 0,
  },
  page: { gap: "12px" },
  card: { flex: "1 1 auto" },
  toolbar: {
    display: "flex",
    gap: "4px",
    justifyContent: "space-between",
    alignItems: "center",
  },
  scroll: { overflow: "auto", minHeight: 0, paddingBlockEnd: "2px" },
  caption: { color: tokens.colorMuted, fontSize: tokens.fontSizeXs },
  cardCaption: { fontSize: "9px" },
  error: { color: tokens.colorDanger },
  explanation: {
    overflowWrap: "anywhere",
    margin: 0,
    maxHeight: "3.5em",
    overflowY: "auto",
  },
  table: { display: "grid", gap: "3px", minWidth: 0 },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr) 22px 20px",
    gap: "4px",
    alignItems: "center",
    minWidth: 0,
  },
  roomy: {
    gridTemplateColumns:
      "minmax(0, 1fr) minmax(0, 1fr) 26px minmax(0, 1.4fr) repeat(3, auto)",
  },
  header: {
    position: "sticky",
    top: 0,
    zIndex: 1,
    backgroundColor: tokens.colorSurface,
    paddingBlock: "2px",
  },
  depthGuide: {
    marginInlineStart: "4px",
    paddingInlineStart: "5px",
    borderInlineStart: `1px solid ${tokens.colorDivider}`,
  },
  input: { minWidth: 0, width: "100%" },
  settings: { display: "grid", gap: "5px", marginBlock: "3px" },
  settingsButton: { justifySelf: "start" },
  json: {
    boxSizing: "border-box",
    flex: "1 1 auto",
    minHeight: "48px",
    width: "100%",
    resize: "none",
    border: `1px solid ${tokens.colorDivider}`,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorSurfaceSunken,
    color: tokens.colorText,
    font: "10px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace",
    padding: "4px",
  },
});

type Dispatch = React.Dispatch<SchemaEditorAction>;

const labels: Record<SchemaFieldTypeChoice, string> = {
  string: "Text",
  integer: "Integer",
  number: "Number",
  boolean: "Boolean",
  choice: "Choice",
  object: "Object",
  "list:string": "Text",
  "list:integer": "Integers",
  "list:number": "Numbers",
  "list:boolean": "Booleans",
  "list:choice": "Choices",
  "list:object": "Objects",
};
const choices: readonly SchemaFieldTypeChoice[] = [
  ...SCHEMA_SCALAR_TYPES,
  "object",
  "list:string",
  "list:integer",
  "list:number",
  "list:boolean",
  "list:object",
];

function AddField({
  dispatch,
  parentId,
  disabled,
}: {
  dispatch: Dispatch;
  parentId?: string;
  disabled: boolean;
}) {
  return (
    <Button
      className="nodrag"
      size="xs"
      variant="dashed"
      disabled={disabled}
      onClick={() =>
        dispatch({ type: "field-add", parentId, id: createUuid() })
      }
    >
      <Plus size={10} /> Add field
    </Button>
  );
}

function FieldRows({
  fields,
  depth,
  dense,
  roomy,
  errors,
  dispatch,
  disabled,
}: {
  fields: readonly SchemaFieldDraft[];
  depth: number;
  dense: boolean;
  roomy: boolean;
  errors: ReadonlyMap<string, string>;
  dispatch: Dispatch;
  disabled: boolean;
}) {
  const controlSize = dense ? "dense" : "md";
  return fields.map((field, index) => {
    const label = field.name || `field ${index + 1}`;
    const error = errors.get(field.id);
    const move = (direction: -1 | 1) =>
      dispatch({ type: "field-move", id: field.id, direction });
    const remove = () => dispatch({ type: "field-remove", id: field.id });
    const typeOptions: {
      value: SchemaFieldTypeChoice;
      label: string;
      disabled?: boolean;
    }[] = [
      ...choices
        .filter((choice) => !choice.startsWith("list:"))
        .map((choice) => ({
          value: choice,
          label: labels[choice],
          disabled: choice === "object" && depth >= SCHEMA_MAX_DEPTH,
        })),
      ...choices
        .filter((choice) => choice.startsWith("list:"))
        .map((choice) => ({
          value: choice,
          label: `List of ${labels[choice].toLowerCase()}`,
          disabled: choice === "list:object" && depth >= SCHEMA_MAX_DEPTH,
        })),
    ];
    // A type the menu cannot offer (a choice read from JSON) still shows up.
    if (!typeOptions.some((option) => option.value === field.type)) {
      typeOptions.push({
        value: field.type,
        label: field.type.startsWith("list:")
          ? `List of ${labels[field.type].toLowerCase()}`
          : labels[field.type],
      });
    }
    const description = (
      <TextInput
        className="nodrag"
        size={controlSize}
        aria-label={`Description for ${label}`}
        placeholder="Description"
        value={field.description}
        disabled={disabled}
        xstyle={s.input}
        onChange={(event) =>
          dispatch({
            type: "field-description",
            id: field.id,
            description: event.target.value,
          })
        }
      />
    );
    return (
      <React.Fragment key={field.id}>
        <div {...stylex.props(s.row, roomy && s.roomy)}>
          <TextInput
            className="nodrag"
            size={controlSize}
            aria-label={`Name for field ${index + 1}`}
            aria-invalid={Boolean(error)}
            title={error}
            value={field.name}
            disabled={disabled}
            xstyle={s.input}
            onChange={(event) =>
              dispatch({
                type: "field-rename",
                id: field.id,
                name: event.target.value,
              })
            }
          />
          <Select
            className="nodrag"
            size={controlSize}
            aria-label={`Type for ${label}`}
            value={field.type}
            disabled={disabled}
            xstyle={s.input}
            options={typeOptions}
            onValueChange={(next) => {
              const choice = typeOptions.find(
                (option) => option.value === next,
              )?.value;
              if (choice)
                dispatch({ type: "field-type", id: field.id, choice });
            }}
          />
          <Checkbox
            className="nodrag"
            size={dense ? "dense" : "sm"}
            aria-label={`Required for ${label}`}
            checked={field.required}
            disabled={disabled}
            onCheckedChange={(required) =>
              dispatch({ type: "field-required", id: field.id, required })
            }
          />
          {roomy ? (
            <>
              {description}
              <IconButton
                className="nodrag"
                label={`Move ${label} up`}
                size="2xs"
                variant="ghost"
                disabled={disabled || index === 0}
                onClick={() => move(-1)}
              >
                <ArrowUp size={12} />
              </IconButton>
              <IconButton
                className="nodrag"
                label={`Move ${label} down`}
                size="2xs"
                variant="ghost"
                disabled={disabled || index === fields.length - 1}
                onClick={() => move(1)}
              >
                <ArrowDown size={12} />
              </IconButton>
              <IconButton
                className="nodrag"
                label={`Delete ${label}`}
                size="2xs"
                variant="ghost"
                disabled={disabled}
                onClick={remove}
              >
                <Trash2 size={12} />
              </IconButton>
            </>
          ) : (
            <Menu>
              <MenuTrigger
                disabled={disabled}
                render={
                  <IconButton
                    className="nodrag"
                    label={`Actions for ${label}`}
                    size="2xs"
                    variant="ghost"
                  />
                }
              >
                <Ellipsis size={13} />
              </MenuTrigger>
              <MenuContent onKeyDown={(event) => event.stopPropagation()}>
                <MenuItem disabled={index === 0} onClick={() => move(-1)}>
                  Move up
                </MenuItem>
                <MenuItem
                  disabled={index === fields.length - 1}
                  onClick={() => move(1)}
                >
                  Move down
                </MenuItem>
                <MenuItem
                  onClick={() =>
                    dispatch({
                      type: "field-disclosure",
                      id: field.id,
                      part: "description",
                      open: !field.descriptionOpen,
                    })
                  }
                >
                  {field.descriptionOpen
                    ? "Hide description"
                    : "Show description"}
                </MenuItem>
                <MenuItem danger onClick={remove}>
                  Delete field
                </MenuItem>
              </MenuContent>
            </Menu>
          )}
        </div>
        {error ? (
          <div {...stylex.props(s.caption, dense && s.cardCaption, s.error)}>
            {error}
          </div>
        ) : null}
        {!roomy && field.descriptionOpen ? description : null}
        {hasSchemaChildren(field.type) ? (
          <div {...stylex.props(s.table, s.depthGuide)}>
            <FieldRows
              fields={field.children}
              depth={depth + 1}
              dense={dense}
              roomy={roomy}
              errors={errors}
              dispatch={dispatch}
              disabled={disabled}
            />
            <AddField
              dispatch={dispatch}
              parentId={field.id}
              disabled={disabled}
            />
          </div>
        ) : null}
      </React.Fragment>
    );
  });
}

function SchemaSettings({
  state,
  dispatch,
  dense,
  disabled,
  onConvertToSchemaBuilder,
}: {
  state: Extract<SchemaEditorState, { mode: "fields" }>;
  dispatch: Dispatch;
  dense: boolean;
  disabled: boolean;
  onConvertToSchemaBuilder?: () => void;
}) {
  const dirty = isSchemaEditorDirty(state);
  return (
    <div {...stylex.props(s.settings)}>
      <Button
        className="nodrag"
        size={dense ? "xs" : "sm"}
        variant="ghost"
        xstyle={s.settingsButton}
        aria-expanded={state.settingsOpen}
        onClick={() => dispatch({ type: "toggle-settings" })}
      >
        {state.settingsOpen ? (
          <ChevronDown size={12} />
        ) : (
          <ChevronRight size={12} />
        )}
        Schema settings
      </Button>
      {state.settingsOpen ? (
        <>
          <TextInput
            className="nodrag"
            size={dense ? "dense" : "md"}
            aria-label="Schema title"
            placeholder="Title"
            value={state.draft.title}
            disabled={disabled}
            onChange={(event) =>
              dispatch({
                type: "root-settings",
                update: { title: event.target.value },
              })
            }
          />
          <TextArea
            className="nodrag nowheel"
            size={dense ? "dense" : "md"}
            aria-label="Schema description"
            placeholder="Description"
            rows={2}
            value={state.draft.description}
            disabled={disabled}
            onChange={(event) =>
              dispatch({
                type: "root-settings",
                update: { description: event.target.value },
              })
            }
          />
          <Switch
            className="nodrag"
            size={dense ? "dense" : "sm"}
            label="Allow extra fields"
            checked={state.draft.additionalProperties !== false}
            disabled={disabled}
            onCheckedChange={(additionalProperties) =>
              dispatch({
                type: "root-settings",
                update: { additionalProperties },
              })
            }
          />
          {onConvertToSchemaBuilder ? (
            <>
              <Button
                className="nodrag"
                size={dense ? "xs" : "sm"}
                variant="secondary"
                disabled={disabled || dirty}
                onClick={onConvertToSchemaBuilder}
              >
                Convert to Schema Builder…
              </Button>
              {dirty ? (
                <span {...stylex.props(s.caption)}>Save first to convert</span>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function SchemaFieldEditor({
  state,
  dispatch,
  density,
  layout,
  disabled = false,
  onConvertToSchemaBuilder,
}: {
  state: SchemaEditorState;
  dispatch: Dispatch;
  density: "card" | "page";
  layout: "compact" | "roomy";
  disabled?: boolean;
  onConvertToSchemaBuilder?: () => void;
}) {
  const [explainAdvanced, setExplainAdvanced] = React.useState(false);
  const dense = density === "card";
  const roomy = layout === "roomy";
  const advanced =
    state.mode === "json" && state.classification.kind === "advanced"
      ? state.classification
      : null;
  const errors =
    state.mode === "fields"
      ? validateSchemaDraft(state.draft)
      : new Map<string, string>();
  const jsonError =
    state.mode === "json" && state.classification.kind === "invalid"
      ? state.classification.error
      : null;
  const caption = stylex.props(s.caption, dense && s.cardCaption);
  const settings =
    state.mode === "fields" ? (
      <SchemaSettings
        state={state}
        dispatch={dispatch}
        dense={dense}
        disabled={disabled}
        onConvertToSchemaBuilder={onConvertToSchemaBuilder}
      />
    ) : null;
  const explanation = advanced
    ? advanced.reasons
        .map(({ path, keyword }) => `${path} (${keyword})`)
        .join(", ")
    : "";
  const scroll = stylex.props(dense && s.scroll);
  const json = stylex.props(s.json);
  return (
    <div {...stylex.props(s.editor, dense ? s.card : s.page)}>
      <div {...stylex.props(s.toolbar)}>
        <SegmentedControl
          aria-label="Schema editor mode"
          className="nodrag"
          size={dense ? "dense" : "sm"}
          value={state.mode}
          disabled={disabled}
          options={[
            {
              value: "fields",
              label: "Fields",
              disabled:
                state.mode === "json" &&
                state.classification.kind !== "structured",
            },
            { value: "json", label: "JSON", disabled: errors.size > 0 },
          ]}
          onValueChange={(mode) => dispatch({ type: "set-mode", mode })}
        />
        {dense && advanced ? (
          <Button
            className="nodrag"
            variant="ghost"
            size="xs"
            aria-expanded={explainAdvanced}
            onClick={() => setExplainAdvanced(!explainAdvanced)}
          >
            <AlertTriangle size={10} /> Advanced: JSON only
          </Button>
        ) : dense && state.mode === "fields" ? (
          <span {...caption}>
            {state.draft.fields.length}{" "}
            {state.draft.fields.length === 1 ? "field" : "fields"}
          </span>
        ) : null}
      </div>
      {advanced && !dense ? (
        <Notice tone="warning">Advanced: JSON only. {explanation}</Notice>
      ) : null}
      {jsonError ? (
        <div role="status" {...stylex.props(s.caption, s.error)}>
          {jsonError}
        </div>
      ) : null}
      {state.mode === "fields" ? (
        <div {...scroll} className={`nodrag nowheel ${scroll.className ?? ""}`}>
          {!dense ? settings : null}
          <div {...stylex.props(s.table)}>
            <div
              {...stylex.props(
                s.row,
                roomy && s.roomy,
                s.header,
                s.caption,
                dense && s.cardCaption,
              )}
              aria-hidden="true"
            >
              <span>Name</span>
              <span>Type</span>
              <span title="Required">*</span>
              {roomy ? <span>Description</span> : null}
            </div>
            <FieldRows
              fields={state.draft.fields}
              depth={0}
              dense={dense}
              roomy={roomy}
              errors={errors}
              dispatch={dispatch}
              disabled={disabled}
            />
            <AddField dispatch={dispatch} disabled={disabled} />
          </div>
          {dense ? settings : null}
        </div>
      ) : (
        <>
          {dense && explainAdvanced && advanced ? (
            <p {...stylex.props(s.caption, s.cardCaption, s.explanation)}>
              {explanation}
            </p>
          ) : null}
          {dense ? (
            <textarea
              {...json}
              className={`nodrag nowheel ${json.className ?? ""}`}
              aria-label="Schema JSON"
              value={state.json}
              readOnly={disabled}
              spellCheck={false}
              onChange={(event) =>
                dispatch({ type: "json-change", text: event.target.value })
              }
            />
          ) : (
            <TextArea
              mono
              rows={16}
              aria-label="Schema JSON"
              value={state.json}
              readOnly={disabled}
              spellCheck={false}
              onChange={(event) =>
                dispatch({ type: "json-change", text: event.target.value })
              }
            />
          )}
        </>
      )}
    </div>
  );
}
