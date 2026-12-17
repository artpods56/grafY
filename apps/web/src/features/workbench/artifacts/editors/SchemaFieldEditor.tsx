"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  MessageSquare,
  MessageSquareText,
  Plus,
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
  SCHEMA_TYPE_LABELS,
  choicesFromText,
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
    gap: "12px",
    minHeight: 0,
    minWidth: 0,
  },
  editorDense: { flex: "1 1 auto", gap: "3px" },
  toolbar: { display: "flex", gap: "8px", alignItems: "center", minWidth: 0 },
  title: {
    flex: 1,
    paddingInline: "4px",
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
    },
    fontSize: tokens.fontSizeReading,
    fontWeight: 600,
  },
  titleDense: { fontSize: tokens.fontSizeXs },
  toolbarSlot: { flex: 1, minWidth: 0 },
  scroll: {
    flex: "1 1 auto",
    overflow: "auto",
    minHeight: 0,
    paddingBlockEnd: "2px",
  },
  caption: { color: tokens.colorMuted, fontSize: tokens.fontSizeXs },
  captionDense: { fontSize: "9px" },
  error: { color: tokens.colorDanger },
  explanation: {
    overflowWrap: "anywhere",
    margin: 0,
    maxHeight: "3.5em",
    overflowY: "auto",
  },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.35fr) minmax(0, 1fr) 54px 26px 26px",
    columnGap: "6px",
    alignItems: "center",
    minHeight: "38px",
  },
  rowDense: {
    gridTemplateColumns: "minmax(0, 1.3fr) minmax(0, 1fr) 40px 20px 20px",
    columnGap: "3px",
    minHeight: "25px",
  },
  header: { minHeight: "22px" },
  headerDense: { minHeight: "16px" },
  centered: { justifySelf: "center" },
  /** A name with the guides of the records it sits in and its own fold. */
  nested: {
    alignSelf: "stretch",
    display: "flex",
    alignItems: "center",
    minWidth: 0,
  },
  guide: {
    alignSelf: "stretch",
    flexShrink: 0,
    boxSizing: "border-box",
    width: "16px",
    marginInlineStart: "10px",
    borderInlineStartWidth: 1,
    borderInlineStartStyle: "solid",
    borderInlineStartColor: tokens.colorBorderStrong,
  },
  guideDense: { width: "8px", marginInlineStart: "8px" },
  foldSlot: { flexShrink: 0, width: "20px" },
  foldSlotDense: { width: "16px" },
  fold: { width: "20px" },
  foldDense: { width: "16px" },
  held: {
    flexShrink: 0,
    paddingInlineStart: "6px",
    color: tokens.colorMuted,
    whiteSpace: "nowrap",
  },
  under: { flex: 1, minWidth: 0, paddingBlockEnd: "8px" },
  underDense: { paddingBlockEnd: "4px" },
  choices: {
    width: "100%",
    justifyContent: "flex-start",
    color: tokens.colorMuted,
    fontWeight: 400,
  },
  choicesDense: { height: "18px" },
  /** The dense control fixes its height, which would ignore `rows`. */
  choicesArea: { height: "auto" },
  choicesText: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  noteSet: { color: tokens.colorText },
  add: { color: tokens.colorMuted },
  /** Quiet buttons between the fields read at the size of the fields. */
  quietDense: { fontSize: "9px" },
  settings: { display: "grid", gap: "8px", marginBlockStart: "8px" },
  settingsDense: { gap: "5px", marginBlockStart: "3px" },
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

/** What every row of one editor shares. */
interface RowContext {
  readonly dense: boolean;
  readonly disabled: boolean;
  readonly dispatch: Dispatch;
  readonly errors: ReadonlyMap<string, string>;
  /** Whether any field folds, so a flat format gives no room to the arrows. */
  readonly folds: boolean;
  /** The field just added: it takes the focus, and is not called wrong yet. */
  readonly addedId: string | null;
  readonly setAddedId: (id: string | null) => void;
}

const TYPE_CHOICES = Object.keys(
  SCHEMA_TYPE_LABELS,
) as readonly SchemaFieldTypeChoice[];

function countErrors(
  fields: readonly SchemaFieldDraft[],
  errors: ReadonlyMap<string, string>,
): number {
  let count = 0;
  for (const field of fields) {
    if (errors.has(field.id)) count += 1;
    count += countErrors(field.children, errors);
  }
  return count;
}

/**
 * Tells when the person has left `area`: after the click that landed elsewhere,
 * or after the key that moved the focus out. Blur is too early. It comes as the
 * mouse goes down, the lines below move, and the click misses its button.
 */
function useLeaving(
  area: React.RefObject<HTMLElement | null>,
  watching: boolean,
  onLeave: () => void,
) {
  const leave = React.useEffectEvent(onLeave);
  React.useEffect(() => {
    if (!watching) return;
    const check = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && area.current?.contains(target)) return;
      leave();
    };
    document.addEventListener("click", check, true);
    document.addEventListener("keyup", check, true);
    return () => {
      document.removeEventListener("click", check, true);
      document.removeEventListener("keyup", check, true);
    };
  }, [area, watching]);
}

/** A text box opened on the last visible line would show only its first row. */
function showWhole(event: React.FocusEvent<HTMLTextAreaElement>) {
  event.currentTarget.scrollIntoView?.({ block: "nearest" });
}

/** The guides of the records a line sits in, then `fold` or the room for one. */
function Nested({
  depth,
  context,
  fold,
  children,
}: {
  depth: number;
  context: RowContext;
  fold?: React.ReactNode;
  children: React.ReactNode;
}) {
  const { dense } = context;
  return (
    <div {...stylex.props(s.nested)}>
      {Array.from({ length: depth }, (_, index) => (
        <span
          key={index}
          aria-hidden="true"
          {...stylex.props(s.guide, dense && s.guideDense)}
        />
      ))}
      {fold ??
        (context.folds ? (
          <span {...stylex.props(s.foldSlot, dense && s.foldSlotDense)} />
        ) : null)}
      {children}
    </div>
  );
}

function AddField({
  parent,
  depth,
  context,
}: {
  parent?: SchemaFieldDraft;
  depth: number;
  context: RowContext;
}) {
  const { dense, disabled, dispatch, setAddedId } = context;
  return (
    <Nested depth={depth} context={context}>
      <Button
        className="nodrag"
        size={dense ? "xs" : "sm"}
        variant="ghost"
        xstyle={[s.add, dense && s.quietDense]}
        disabled={disabled}
        onClick={() => {
          const id = createUuid();
          setAddedId(id);
          dispatch({ type: "field-add", parentId: parent?.id, id });
        }}
      >
        <Plus size={dense ? 10 : 12} />
        {parent?.name ? `Add field to ${parent.name}` : "Add field"}
      </Button>
    </Nested>
  );
}

/**
 * The values of a choice: one line of text at rest, one value per line while
 * they are edited. The raw text is kept while typing, so a new empty line
 * stays until it is filled.
 */
function FieldChoices({
  field,
  label,
  context: { dense, disabled, dispatch },
}: {
  field: SchemaFieldDraft;
  label: string;
  context: RowContext;
}) {
  const [text, setText] = React.useState<string | null>(null);
  const area = React.useRef<HTMLTextAreaElement>(null);
  useLeaving(area, text !== null, () => setText(null));
  if (text === null && field.choices.length > 0) {
    return (
      <Button
        className="nodrag"
        size={dense ? "xs" : "sm"}
        variant="ghost"
        xstyle={[s.choices, dense && s.quietDense, dense && s.choicesDense]}
        disabled={disabled}
        aria-label={`Edit choices for ${label}`}
        onClick={() => setText(field.choices.join("\n"))}
      >
        <span {...stylex.props(s.choicesText)}>{field.choices.join(", ")}</span>
      </Button>
    );
  }
  return (
    <TextArea
      ref={area}
      className="nodrag nowheel"
      size={dense ? "dense" : "md"}
      rows={Math.min(Math.max(3, field.choices.length + 1), 8)}
      xstyle={s.choicesArea}
      aria-label={`Choices for ${label}`}
      placeholder="One choice per line. You can paste a column from a spreadsheet."
      autoFocus={text !== null}
      value={text ?? ""}
      disabled={disabled}
      onFocus={showWhole}
      onChange={(event) => {
        setText(event.target.value);
        dispatch({
          type: "field-choices",
          id: field.id,
          choices: choicesFromText(event.target.value),
        });
      }}
    />
  );
}

function FieldRow({
  field,
  index,
  last,
  depth,
  context,
}: {
  field: SchemaFieldDraft;
  index: number;
  last: boolean;
  depth: number;
  context: RowContext;
}) {
  const { dense, disabled, dispatch, errors, addedId, setAddedId } = context;
  const label = field.name || `field ${index + 1}`;
  const added = addedId === field.id;
  const nameInput = React.useRef<HTMLInputElement>(null);
  useLeaving(nameInput, added, () => setAddedId(null));
  const isRecord = hasSchemaChildren(field.type);
  const folded = isRecord && !field.childrenOpen;
  const hiddenErrors = folded ? countErrors(field.children, errors) : 0;
  let error = added ? undefined : errors.get(field.id);
  if (!error && hiddenErrors > 0)
    error =
      hiddenErrors === 1
        ? "1 field inside needs attention"
        : `${hiddenErrors} fields inside need attention`;
  const controlSize = dense ? "dense" : "md";
  const iconSize = dense ? 12 : 14;
  const buttonSize = dense ? "2xs" : "sm";
  const caption = [s.caption, dense && s.captionDense];
  const under = stylex.props(s.under, dense && s.underDense);
  const disclose = (part: "description" | "children", open: boolean) =>
    dispatch({ type: "field-disclosure", id: field.id, part, open });
  return (
    <>
      <div {...stylex.props(s.row, dense && s.rowDense)}>
        <Nested
          depth={depth}
          context={context}
          fold={
            isRecord ? (
              <IconButton
                className="nodrag"
                label={folded ? `Unfold ${label}` : `Fold ${label}`}
                size="2xs"
                variant="ghost"
                xstyle={dense ? s.foldDense : s.fold}
                aria-expanded={!folded}
                onClick={() => disclose("children", folded)}
              >
                {folded ? (
                  <ChevronRight size={iconSize} />
                ) : (
                  <ChevronDown size={iconSize} />
                )}
              </IconButton>
            ) : undefined
          }
        >
          <TextInput
            ref={nameInput}
            className="nodrag"
            size={controlSize}
            aria-label={`Name for field ${index + 1}`}
            aria-invalid={Boolean(error)}
            title={error}
            placeholder="Field name"
            autoFocus={added}
            value={field.name}
            disabled={disabled}
            onChange={(event) =>
              dispatch({
                type: "field-rename",
                id: field.id,
                name: event.target.value,
              })
            }
          />
          {folded ? (
            <span {...stylex.props(...caption, s.held)}>
              {field.children.length}{" "}
              {field.children.length === 1 ? "field" : "fields"}
            </span>
          ) : null}
        </Nested>
        <Select
          className="nodrag"
          size={controlSize}
          aria-label={`Type for ${label}`}
          value={field.type}
          disabled={disabled}
          options={TYPE_CHOICES.map((choice) => ({
            value: choice,
            label: SCHEMA_TYPE_LABELS[choice],
            disabled: hasSchemaChildren(choice) && depth >= SCHEMA_MAX_DEPTH,
          }))}
          onValueChange={(next) => {
            const choice = TYPE_CHOICES.find((type) => type === next);
            if (choice) dispatch({ type: "field-type", id: field.id, choice });
          }}
        />
        <span {...stylex.props(s.centered)}>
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
        </span>
        <IconButton
          className="nodrag"
          label={
            field.description ? `Note for ${label}` : `Add note to ${label}`
          }
          title={field.description || "Add a note"}
          size={buttonSize}
          variant="ghost"
          xstyle={field.description ? s.noteSet : undefined}
          aria-expanded={field.descriptionOpen}
          onClick={() => disclose("description", !field.descriptionOpen)}
        >
          {field.description ? (
            <MessageSquareText size={iconSize} />
          ) : (
            <MessageSquare size={iconSize} />
          )}
        </IconButton>
        <Menu>
          <MenuTrigger
            disabled={disabled}
            render={
              <IconButton
                className="nodrag"
                label={`Actions for ${label}`}
                size={buttonSize}
                variant="ghost"
              />
            }
          >
            <Ellipsis size={iconSize} />
          </MenuTrigger>
          <MenuContent onKeyDown={(event) => event.stopPropagation()}>
            <MenuItem
              disabled={index === 0}
              onClick={() =>
                dispatch({ type: "field-move", id: field.id, direction: -1 })
              }
            >
              Move up
            </MenuItem>
            <MenuItem
              disabled={last}
              onClick={() =>
                dispatch({ type: "field-move", id: field.id, direction: 1 })
              }
            >
              Move down
            </MenuItem>
            <MenuItem
              danger
              onClick={() => dispatch({ type: "field-remove", id: field.id })}
            >
              Delete field
            </MenuItem>
          </MenuContent>
        </Menu>
      </div>
      {error ? (
        <Nested depth={depth} context={context}>
          <div {...stylex.props(...caption, s.error)}>{error}</div>
        </Nested>
      ) : null}
      {field.type === "choice" || field.type === "list:choice" ? (
        <Nested depth={depth} context={context}>
          <div {...under}>
            <FieldChoices field={field} label={label} context={context} />
          </div>
        </Nested>
      ) : null}
      {field.descriptionOpen ? (
        <Nested depth={depth} context={context}>
          <div {...under}>
            <TextArea
              className="nodrag nowheel"
              size={controlSize}
              rows={2}
              aria-label={`Note text for ${label}`}
              placeholder="A short hint for this field. Longer rules go in Instructions."
              autoFocus
              value={field.description}
              disabled={disabled}
              onFocus={showWhole}
              onChange={(event) =>
                dispatch({
                  type: "field-description",
                  id: field.id,
                  description: event.target.value,
                })
              }
            />
          </div>
        </Nested>
      ) : null}
      {isRecord && !folded ? (
        <>
          <FieldRows
            fields={field.children}
            depth={depth + 1}
            context={context}
          />
          <AddField parent={field} depth={depth + 1} context={context} />
        </>
      ) : null}
    </>
  );
}

function FieldRows({
  fields,
  depth,
  context,
}: {
  fields: readonly SchemaFieldDraft[];
  depth: number;
  context: RowContext;
}) {
  return fields.map((field, index) => (
    <FieldRow
      key={field.id}
      field={field}
      index={index}
      last={index === fields.length - 1}
      depth={depth}
      context={context}
    />
  ));
}

function FormatSettings({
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
    <div {...stylex.props(s.settings, dense && s.settingsDense)}>
      <Button
        className="nodrag"
        size={dense ? "xs" : "sm"}
        variant="ghost"
        xstyle={[s.settingsButton, s.add, dense && s.quietDense]}
        aria-expanded={state.settingsOpen}
        onClick={() => dispatch({ type: "toggle-settings" })}
      >
        {state.settingsOpen ? (
          <ChevronDown size={12} />
        ) : (
          <ChevronRight size={12} />
        )}
        Format settings
      </Button>
      {state.settingsOpen ? (
        <>
          <TextArea
            className="nodrag nowheel"
            size={dense ? "dense" : "md"}
            aria-label="Format description"
            placeholder="What the whole format is for"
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
                <span {...stylex.props(s.caption, dense && s.captionDense)}>
                  Save first to convert
                </span>
              ) : null}
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

/** One editor for the canvas card (`card`) and the dialog (`page`): the same lines at two sizes. */
export function SchemaFieldEditor({
  state,
  dispatch,
  density,
  disabled = false,
  onConvertToSchemaBuilder,
}: {
  state: SchemaEditorState;
  dispatch: Dispatch;
  density: "card" | "page";
  disabled?: boolean;
  onConvertToSchemaBuilder?: () => void;
}) {
  const [explainAdvanced, setExplainAdvanced] = React.useState(false);
  const [addedId, setAddedId] = React.useState<string | null>(null);
  const dense = density === "card";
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
  const caption = [s.caption, dense && s.captionDense];
  const explanation = advanced
    ? advanced.reasons
        .map(({ path, keyword }) => `${path} (${keyword})`)
        .join(", ")
    : "";
  const scroll = stylex.props(dense && s.scroll);
  const json = stylex.props(s.json);
  const context: RowContext | null =
    state.mode === "fields"
      ? {
          dense,
          disabled,
          dispatch,
          errors,
          folds: state.draft.fields.some(({ type }) => hasSchemaChildren(type)),
          addedId,
          setAddedId,
        }
      : null;
  return (
    <div {...stylex.props(s.editor, dense && s.editorDense)}>
      <div {...stylex.props(s.toolbar)}>
        {state.mode === "fields" ? (
          <TextInput
            className="nodrag"
            size={dense ? "dense" : "md"}
            aria-label="Format name"
            placeholder="Name this format"
            value={state.draft.title}
            disabled={disabled}
            xstyle={[s.title, dense && s.titleDense]}
            onChange={(event) =>
              dispatch({
                type: "root-settings",
                update: { title: event.target.value },
              })
            }
          />
        ) : (
          <div {...stylex.props(s.toolbarSlot)}>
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
            ) : null}
          </div>
        )}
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
      </div>
      {advanced && !dense ? (
        <Notice tone="warning">Advanced: JSON only. {explanation}</Notice>
      ) : null}
      {jsonError ? (
        <div role="status" {...stylex.props(...caption, s.error)}>
          {jsonError}
        </div>
      ) : null}
      {state.mode === "fields" && context ? (
        <div {...scroll} className={`nodrag nowheel ${scroll.className ?? ""}`}>
          {state.draft.fields.length > 0 ? (
            <div
              {...stylex.props(
                s.row,
                dense && s.rowDense,
                s.header,
                dense && s.headerDense,
                ...caption,
              )}
              aria-hidden="true"
            >
              <Nested depth={0} context={context}>
                Name
              </Nested>
              <span>Type</span>
              <span {...stylex.props(s.centered)}>Required</span>
            </div>
          ) : null}
          <FieldRows fields={state.draft.fields} depth={0} context={context} />
          <AddField depth={0} context={context} />
          <FormatSettings
            state={state}
            dispatch={dispatch}
            dense={dense}
            disabled={disabled}
            onConvertToSchemaBuilder={onConvertToSchemaBuilder}
          />
        </div>
      ) : null}
      {state.mode === "json" ? (
        <>
          {dense && explainAdvanced && advanced ? (
            <p {...stylex.props(...caption, s.explanation)}>{explanation}</p>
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
      ) : null}
    </div>
  );
}
