"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, TextArea, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  fieldAllowsNull,
  SCHEMA_BUILDER_TYPE_LABELS,
  schemaBuilderTypeChoice,
  withSchemaBuilderTypeChoice,
  type SchemaBuilderField,
  type SchemaValueOptions,
  type SchemaBuilderTypeChoice,
} from "../authoring/schema-builder";
import { planSchemaBuilderConversion } from "../authoring/schema-builder-conversion";
import { createUuid } from "../authoring/uuid";
import {
  boundsFor,
  prepareBuilderSave,
  readBuilderConfig,
  reduceEditor,
  removedInputs,
  startEditor,
  type BuilderEditorProps,
  type InitialChoice,
} from "./schema-builder-editor";

const s = stylex.create({
  stack: {
    display: "grid",
    gap: "12px",
    minWidth: 0,
    gridTemplateColumns: "minmax(0, 1fr)",
  },
  row: { display: "flex", gap: "12px", alignItems: "center", flexWrap: "wrap" },
  pair: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))",
    gap: "12px",
    alignItems: "end",
  },
  footer: {
    padding: "12px 16px",
    borderTop: `1px solid ${tokens.colorDivider}`,
    justifyContent: "flex-end",
  },
  list: {
    minWidth: 0,
    display: "grid",
    gap: "6px",
    gridTemplateColumns: "minmax(0,1fr)",
  },
  item: {
    minWidth: 0,
    border: `1px solid ${tokens.colorBorder}`,
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurface,
  },
  summary: {
    padding: "10px 12px",
    cursor: "pointer",
    overflowWrap: "anywhere",
    fontSize: tokens.fontSizeSm,
    color: tokens.colorText,
    backgroundColor: tokens.colorSurfaceSunken,
    borderRadius: tokens.radiusMd,
  },
  hint: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    overflowWrap: "anywhere",
  },
  info: { marginInlineStart: "10px" },
  inner: { padding: "12px" },
  actions: { marginInlineStart: "auto", display: "flex", gap: "4px" },
  section: {
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorText,
  },
  tabs: { marginInline: "16px", marginBottom: "8px" },
  subhead: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
  },
  option: {
    display: "grid",
    alignItems: "center",
    gridTemplateColumns: "minmax(0,1fr) auto",
    gap: "4px",
  },
  error: {
    paddingInline: "16px",
    paddingBottom: "8px",
    overflowWrap: "anywhere",
    maxHeight: "16vh",
    overflow: "auto",
  },
});

type ListProps = {
  fields: SchemaBuilderField[];
  definitions: SchemaBuilderField[];
  level: "root" | "definitions" | "nested";
  initialId?: string;
  onChange: (fields: SchemaBuilderField[]) => void;
};

function FieldList({
  fields,
  definitions,
  level,
  initialId,
  onChange,
}: ListProps) {
  const definition = level === "definitions";
  const label = definition ? "definition" : "field";
  const add = () => {
    onChange([
      ...fields,
      {
        id: createUuid(),
        kind: definition ? "object" : "string",
        name: "",
        description: "",
        required: !definition,
        nullable: false,
      },
    ]);
  };
  return (
    <div {...stylex.props(s.list)}>
      <div {...stylex.props(s.subhead)}>
        <span {...stylex.props(s.section)}>
          {definition ? "Definitions" : "Fields"} · {fields.length}
        </span>
        <Button variant="secondary" size="sm" onClick={add}>
          <Plus size={14} />
          Add {label}
        </Button>
      </div>
      {!fields.length ? (
        <span {...stylex.props(s.hint)}>
          {definition
            ? "Define an object or choice once, then select it as a field or list item."
            : "Add a field to describe this object."}
        </span>
      ) : null}
      {fields.map((field, index) => {
        const move = (by: number) => {
          const next = [...fields];
          next.splice(index, 1);
          next.splice(index + by, 0, field);
          onChange(next);
        };
        return (
          <FieldRow
            key={field.id}
            field={field}
            index={index}
            level={level}
            definitions={definitions}
            initiallyOpen={!field.name || field.id === initialId}
            onChange={(next) =>
              onChange(fields.map((other, i) => (i === index ? next : other)))
            }
            actions={
              <div {...stylex.props(s.actions)}>
                <IconButton
                  size="sm"
                  label={`Move ${field.name} up`}
                  disabled={index === 0}
                  onClick={() => move(-1)}
                >
                  <ArrowUp size={14} />
                </IconButton>
                <IconButton
                  size="sm"
                  label={`Move ${field.name} down`}
                  disabled={index === fields.length - 1}
                  onClick={() => move(1)}
                >
                  <ArrowDown size={14} />
                </IconButton>
                <IconButton
                  size="sm"
                  label={`Remove ${label} ${field.name}`}
                  onClick={() => onChange(fields.filter((_, i) => i !== index))}
                >
                  <Trash2 size={14} />
                </IconButton>
              </div>
            }
          />
        );
      })}
    </div>
  );
}

const typeOptions = Object.entries(SCHEMA_BUILDER_TYPE_LABELS).map(
  ([value, label]) => ({ value, label }),
);

function Bounds({
  kind,
  options,
  patch,
  prefix = "",
}: {
  kind: SchemaBuilderField["kind"];
  options: SchemaValueOptions;
  patch: (change: SchemaValueOptions) => void;
  prefix?: string;
}) {
  const bounds = boundsFor(kind);
  if (!bounds) return null;
  return (
    <div {...stylex.props(s.pair)}>
      {([bounds[0], bounds[1]] as const).map((key, i) => (
        <Field
          key={key}
          label={`${prefix}${bounds[2]} · ${i ? "Maximum" : "Minimum"}`}
        >
          <TextInput
            type="number"
            step={bounds[0] === "minimum" ? "any" : 1}
            min={bounds[0] === "minimum" ? undefined : 0}
            placeholder="No limit"
            value={options[key] ?? ""}
            onChange={(e) =>
              patch({
                [key]:
                  e.target.value === "" ? undefined : e.target.valueAsNumber,
              })
            }
          />
        </Field>
      ))}
    </div>
  );
}

function FieldRow({
  field,
  level,
  definitions,
  initiallyOpen,
  index,
  actions,
  onChange,
}: Pick<ListProps, "level" | "definitions"> & {
  field: SchemaBuilderField;
  initiallyOpen: boolean;
  index: number;
  actions: React.ReactNode;
  onChange: (field: SchemaBuilderField) => void;
}) {
  const [open, setOpen] = React.useState(initiallyOpen);
  const definition = level === "definitions";
  const patch = (change: Partial<SchemaBuilderField>) =>
    onChange({ ...field, ...change });
  const patchItem = (change: SchemaValueOptions) =>
    patch({ item_options: { ...field.item_options, ...change } });
  const kind = field.item_kind ?? field.kind;
  const type = schemaBuilderTypeChoice(field);
  const nullable = fieldAllowsNull(field);
  const name =
    field.name || `${definition ? "Definition" : "Field"} ${index + 1}`;
  const target = definitions.find((d) => d.id === field.ref);
  const bounds = boundsFor(field.kind);
  const values = field.enum_values ?? [];
  const options = typeOptions.filter(({ value }) =>
    definition
      ? value === "enum" || value === "object"
      : level === "root" || !value.endsWith("schema"),
  );
  const summary = [
    SCHEMA_BUILDER_TYPE_LABELS[type],
    target?.name,
    kind === "object" ? `${field.fields?.length ?? 0} fields` : null,
    kind === "enum" ? `${values.length} choices` : null,
    !definition && (field.required ? "Required" : "Optional"),
    nullable && "Nullable",
    bounds && field[bounds[0]] !== undefined && `Min ${field[bounds[0]]}`,
    bounds && field[bounds[1]] !== undefined && `Max ${field[bounds[1]]}`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      {...stylex.props(s.item)}
    >
      <summary {...stylex.props(s.summary)}>
        <strong>{name}</strong>
        <span {...stylex.props(s.hint, s.info)}>{summary}</span>
      </summary>
      {open ? (
        <div {...stylex.props(s.inner, s.stack)}>
          <div {...stylex.props(s.pair)}>
            <Field label={definition ? "Definition name" : "Field name"}>
              <TextInput
                autoFocus={!field.name}
                value={field.name}
                onChange={(e) => patch({ name: e.target.value })}
              />
            </Field>
            <Field label="Type">
              <Select
                block
                options={options}
                value={type}
                onValueChange={(choice) =>
                  onChange(
                    withSchemaBuilderTypeChoice(
                      { ...field, nullable },
                      choice as SchemaBuilderTypeChoice,
                    ),
                  )
                }
              />
            </Field>
          </div>
          <div {...stylex.props(s.row)}>
            {!definition ? (
              <>
                <Checkbox
                  label="Required"
                  checked={field.required}
                  onCheckedChange={(required) => patch({ required, nullable })}
                />
                <Checkbox
                  label="Nullable"
                  checked={nullable}
                  onCheckedChange={(nullable) => patch({ nullable })}
                />
              </>
            ) : null}
            {kind === "object" ? (
              <Checkbox
                label="Allow extra fields"
                checked={field.additional_properties ?? false}
                onCheckedChange={(additional_properties) =>
                  patch({ additional_properties })
                }
              />
            ) : null}
            {field.item_kind ? (
              <Checkbox
                label="Nullable items"
                checked={field.item_options?.nullable ?? false}
                onCheckedChange={(nullable) => patchItem({ nullable })}
              />
            ) : null}
            {actions}
          </div>
          {kind === "ref" ? (
            <Field
              label="Definition"
              description={
                !definitions.length
                  ? "Add a reusable object or choice in Definitions."
                  : undefined
              }
            >
              <Select
                block
                options={definitions.map((d) => ({
                  label: d.name || "Unnamed definition",
                  value: d.id,
                }))}
                value={target?.id ?? null}
                placeholder="Choose a definition"
                onValueChange={(ref) => patch({ ref })}
              />
            </Field>
          ) : null}
          {kind === "enum" ? (
            <div {...stylex.props(s.list)}>
              <div {...stylex.props(s.subhead)}>
                <span {...stylex.props(s.section)}>Choices</span>
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => patch({ enum_values: [...values, ""] })}
                >
                  <Plus size={14} />
                  Add choice
                </Button>
              </div>
              {values.map((option, i) => (
                <div key={i} {...stylex.props(s.option)}>
                  <TextInput
                    aria-label={`Choice ${i + 1} for ${name}`}
                    value={option}
                    onChange={(event) =>
                      patch({
                        enum_values: values.map((other, j) =>
                          i === j ? event.target.value : other,
                        ),
                      })
                    }
                  />
                  <IconButton
                    size="sm"
                    label={`Remove choice ${i + 1}`}
                    onClick={() =>
                      patch({ enum_values: values.filter((_, j) => i !== j) })
                    }
                  >
                    <Trash2 size={14} />
                  </IconButton>
                </div>
              ))}
            </div>
          ) : null}
          <Bounds kind={field.kind} options={field} patch={patch} />
          {field.item_kind ? (
            <Bounds
              kind={field.item_kind}
              prefix="Item · "
              options={field.item_options ?? {}}
              patch={patchItem}
            />
          ) : null}
          <details>
            <summary {...stylex.props(s.summary)}>
              Titles and descriptions
            </summary>
            <div {...stylex.props(s.pair, s.inner)}>
              <Field label="Title">
                <TextInput
                  value={field.title ?? ""}
                  onChange={(e) => patch({ title: e.target.value })}
                />
              </Field>
              <Field label="Description">
                <TextArea
                  rows={2}
                  value={field.description}
                  onChange={(e) => patch({ description: e.target.value })}
                />
              </Field>
              {field.item_kind ? (
                <>
                  <Field label="Item title">
                    <TextInput
                      value={field.item_options?.title ?? ""}
                      onChange={(e) => patchItem({ title: e.target.value })}
                    />
                  </Field>
                  <Field label="Item description">
                    <TextArea
                      rows={2}
                      value={field.item_options?.description ?? ""}
                      onChange={(e) =>
                        patchItem({ description: e.target.value })
                      }
                    />
                  </Field>
                </>
              ) : null}
            </div>
          </details>
          {kind === "object" ? (
            <FieldList
              fields={field.fields ?? []}
              definitions={definitions}
              level="nested"
              onChange={(fields) => patch({ fields })}
            />
          ) : null}
        </div>
      ) : null}
    </details>
  );
}

export default function SchemaBuilderEditor({
  config,
  initial,
  onClose,
  onApply,
}: BuilderEditorProps & { initial?: InitialChoice; onClose: () => void }) {
  const [original] = React.useState(() => readBuilderConfig(config));
  const [state, dispatch] = React.useReducer(reduceEditor, original, (source) =>
    startEditor(source, initial),
  );
  const { draft, section } = state;
  const save = prepareBuilderSave(draft);
  const removed = removedInputs(original, draft);
  const stale =
    JSON.stringify(original) !== JSON.stringify(readBuilderConfig(config));
  const problem = stale
    ? "This schema changed while you were editing. Reopen the editor to see the latest fields."
    : state.section === "import"
      ? state.error
      : save.issue;
  const edit = (patch: Partial<typeof draft>) =>
    dispatch({ type: "edit", patch });
  const readFile = async (file: File) => {
    dispatch({ type: "read" });
    try {
      dispatch({ type: "text", text: await file.text() });
    } catch {
      dispatch({
        type: "text",
        text: "",
        error: "Could not read the file. Paste its JSON instead.",
      });
    }
  };
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent
        size="wideSheet"
        className="nodrag nowheel"
        onKeyDown={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => e.stopPropagation()}
      >
        <DialogHeader>
          <DialogTitle>Edit schema</DialogTitle>
          <DialogDescription>
            Required fields must be present. Nullable fields can contain null.
          </DialogDescription>
        </DialogHeader>
        <SegmentedControl
          aria-label="Schema section"
          xstyle={s.tabs}
          value={section}
          disabled={state.section === "import" && state.reading}
          onValueChange={(section: typeof state.section) =>
            dispatch({ type: "section", section })
          }
          options={[
            { value: "fields", label: "Fields" },
            { value: "definitions", label: "Definitions" },
            { value: "import", label: "Import JSON" },
          ]}
        />
        <DialogBody key={section}>
          <div {...stylex.props(s.stack)}>
            {state.section === "import" ? (
              <>
                <Field label="JSON Schema file">
                  <input
                    type="file"
                    aria-label="JSON Schema file"
                    accept=".json,application/json,application/schema+json"
                    disabled={state.reading}
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void readFile(file);
                      e.target.value = "";
                    }}
                  />
                </Field>
                <Field
                  label="Paste JSON Schema"
                  description="Review replaces this draft. Your node changes only when you apply the schema."
                >
                  <TextArea
                    rows={14}
                    mono
                    placeholder='{"type":"object","properties":{…}}'
                    value={state.text}
                    disabled={state.reading}
                    onChange={(e) =>
                      dispatch({ type: "text", text: e.target.value })
                    }
                  />
                </Field>
              </>
            ) : (
              <>
                {section === "fields" ? (
                  <>
                    <div {...stylex.props(s.pair)}>
                      <Field label="Format name">
                        <TextInput
                          value={draft.title}
                          onChange={(e) => edit({ title: e.target.value })}
                        />
                      </Field>
                      <Field label="Format description">
                        <TextArea
                          rows={2}
                          value={draft.description}
                          onChange={(e) =>
                            edit({ description: e.target.value })
                          }
                        />
                      </Field>
                    </div>
                    <div {...stylex.props(s.row)}>
                      <Checkbox
                        label="Allow extra fields"
                        checked={draft.additional_properties}
                        onCheckedChange={(additional_properties) =>
                          edit({ additional_properties })
                        }
                      />
                      <Checkbox
                        label="Include Draft 2020-12 declaration"
                        checked={draft.declare_dialect}
                        onCheckedChange={(declare_dialect) =>
                          edit({ declare_dialect })
                        }
                      />
                    </div>
                  </>
                ) : (
                  <span {...stylex.props(s.hint)}>
                    Use a definition in any field by choosing Definition or List
                    of definitions as its type.
                  </span>
                )}
                <FieldList
                  fields={draft[state.section]}
                  level={state.section === "fields" ? "root" : "definitions"}
                  definitions={draft.definitions}
                  initialId={initial?.id}
                  onChange={(fields) => edit({ [state.section]: fields })}
                />
              </>
            )}
          </div>
        </DialogBody>
        {problem || (section !== "import" && removed.length > 0) ? (
          <div {...stylex.props(s.error)}>
            <Notice tone={problem ? "danger" : "warning"}>
              {problem ??
                `Applying will remove these inputs and their wires — ${removed.join(", ")}.`}
            </Notice>
          </div>
        ) : null}
        <div {...stylex.props(s.row, s.footer)}>
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          {state.section === "import" ? (
            <Button
              variant="primary"
              disabled={stale || state.reading || !state.text.trim()}
              onClick={() =>
                dispatch({
                  type: "review",
                  plan: planSchemaBuilderConversion(state.text, createUuid),
                })
              }
            >
              Review schema
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={!!problem}
              onClick={() => {
                onApply(save.config);
                onClose();
              }}
            >
              Apply schema
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
