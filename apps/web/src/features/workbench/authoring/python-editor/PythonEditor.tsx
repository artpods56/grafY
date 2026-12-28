"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { zoomInk } from "@/lib/stylex/zoom-ink";
import { formatArtifactTypeContract } from "../../artifacts/artifact-type-label";
import { artifactTypeKey } from "../../artifacts/artifact-type-key";
import type { PythonSource } from "./editor-reducer";
import type { Port } from "@/lib/api/contract";
import { CodeArea, editorEvents } from "./CodeArea";
import { PythonContext } from "./use-python-authoring";
import { usePythonEditor } from "./use-python-editor";

export type PythonEditorSource = PythonSource & {
  inputs: readonly Port[];
  outputs: readonly Port[];
};
type Editor = ReturnType<typeof usePythonEditor>;

const s = stylex.create({
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
    minHeight: 0,
    height: "100%",
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
  },
  compact: {
    boxSizing: "border-box",
    paddingInline: "10px",
    fontSize: "10px",
    gap: "4px",
  },
  toolbar: {
    display: "flex",
    gap: "4px",
    alignItems: "center",
    flexWrap: "wrap",
    flexShrink: 0,
  },
  badge: {
    color: tokens.colorWarning,
    backgroundColor: tokens.colorWarningSoft,
    paddingInline: "5px",
    borderRadius: tokens.radiusSm,
  },
  summary: {
    margin: 0,
    overflow: "hidden",
    whiteSpace: "pre",
    fontFamily: tokens.fontMono,
    padding: "8px",
    backgroundColor: tokens.colorSurfaceRaised,
    borderRadius: tokens.radiusSm,
  },
  helpCode: {
    margin: 0,
    padding: "8px",
    overflowX: "auto",
    whiteSpace: "pre-wrap",
    fontFamily: tokens.fontMono,
    fontSize: tokens.fontSizeXs,
    backgroundColor: tokens.colorSurfaceRaised,
    borderRadius: tokens.radiusSm,
  },
  details: {
    maxHeight: "38%",
    overflow: "auto",
    overflowWrap: "anywhere",
    flexShrink: 0,
  },
  dialog: {
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr) minmax(230px, 30%)",
      "@media (max-width: 720px)": "minmax(0, 1fr)",
    },
    gap: "16px",
    height: "100%",
    minHeight: 0,
  },
  expanded: {
    height: {
      default: "100%",
      "@media (max-width: 720px)": "min(55dvh, 480px)",
    },
    minHeight: "160px",
  },
  panel: {
    minWidth: 0,
    overflowY: { default: "auto", "@media (max-width: 720px)": "visible" },
    overflowWrap: "anywhere",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    fontSize: tokens.fontSizeSm,
  },
  item: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    gap: "6px",
  },
  muted: { color: tokens.colorMuted, fontSize: tokens.fontSizeXs },
  heading: { margin: 0, fontSize: tokens.fontSizeSm, fontWeight: 600 },
  error: { color: tokens.colorDanger },
});

const PYTHON_LINEAGE_EXAMPLE = `# Shared keys (or on="id" for one)
lineage.by_key(
    output="result", source="records",
    on=["id", "district"],
)

# Different names, same key order
lineage.by_key(
    output="result", source="records",
    output_on=["id", "district"],
    source_on=["number", "district"],
)

# Same rows in the same order
lineage.identity(output="result", source="records")

# Zero-based (output, input) indices
lineage.explicit(
    output="result", source="records",
    pairs=[(0, 0)],
)`;

/** Concise sandbox API reference shown beside the expanded Python editor. */
export function PythonLineageHelp() {
  const headingId = React.useId();
  return (
    <section aria-labelledby={headingId}>
      <h3 id={headingId} {...stylex.props(s.heading)}>
        Record lineage
      </h3>
      <p {...stylex.props(s.muted)}>
        Choose one example inside <code>run()</code> and replace the port and
        column names. Each string must identify one column by ID or title.
        Duplicate titles and IDs that match another column’s title raise an
        error. Use <code>{'lineage.column_id("Code__2")'}</code> to specify an
        ID.
      </p>
      <p {...stylex.props(s.muted)}>
        For different names, use equal-length lists in the same order. By
        default, <code>{'"001"'}</code> and <code>{'"1"'}</code> are distinct.
        Set <code>strict_text=False</code> to compare numeric strings by value.
      </p>
      <pre {...stylex.props(s.helpCode)}>{PYTHON_LINEAGE_EXAMPLE}</pre>
    </section>
  );
}

export function AddInputButton({ nodeId }: { nodeId: string }) {
  const session = React.useContext(PythonContext);
  return (
    <Button
      size="xs"
      variant="dashed"
      {...editorEvents}
      disabled={!session?.editable}
      title="Drag an output or file here, or click to add a text input"
      onClick={() =>
        session?.addInput(nodeId, {
          name_hint: "value",
          shape: "one",
          required: true,
          artifact_type: { id: "scalar.text", schema_version: 1 },
        })
      }
    >
      + Add input
    </Button>
  );
}

function Details({ state }: Pick<Editor, "state">) {
  const diff = state.previewResult?.diff;
  return (
    <div {...stylex.props(s.details)} aria-live="polite">
      {state.error && <Notice tone="danger">{state.error}</Notice>}
      {state.diagnostics.map(({ line, column, message }, index) => (
        <div key={index} {...stylex.props(s.error)}>
          {line != null ? `${line}:${column ?? 1} · ` : ""}
          {message}
        </div>
      ))}
      {diff && (
        <>
          {state.previewResult?.valid && <div>Valid signature</div>}
          {(["inputs", "outputs"] as const).map((direction) => {
            const added = diff[`added_${direction}`];
            const removed = diff[`removed_${direction}`];
            const renamed = diff[`renamed_${direction}`] ?? {};
            return (
              <React.Fragment key={direction}>
                {!!added.length && (
                  <div>
                    Added {direction} · {added.join(", ")}
                  </div>
                )}
                {!!removed.length && (
                  <div>
                    Removed {direction} · {removed.join(", ")}
                  </div>
                )}
                {Object.entries(renamed).map(([from, to]) => (
                  <div key={from}>
                    Renamed {direction} · {from} → {to}
                  </div>
                ))}
              </React.Fragment>
            );
          })}
          {(["edges", "origins", "cards", "views"] as const).map((group) =>
            diff[`affected_${group}`]?.map((impact, index) => (
              <div
                key={group + index}
                {...stylex.props(impact.action === "broken" && s.error)}
              >
                {group} · {impact.id} {impact.pane_id} · {impact.port}{" "}
                {impact.new_port && `→ ${impact.new_port}`} · {impact.action}
              </div>
            )),
          )}
        </>
      )}
    </div>
  );
}

function Ports({
  editor,
  source,
}: {
  editor: Editor;
  source: PythonEditorSource;
}) {
  const { state, session, dispatch, busy } = editor;
  const ports = state.previewResult?.ports ?? source;
  const locked = !session?.editable || busy || state.isDirty || state.conflict;
  return (
    <aside {...stylex.props(s.panel)} aria-label="Python ports">
      <strong>Ports</strong>
      <div {...stylex.props(s.muted)}>
        {state.isDirty
          ? "Preview to check the draft. Apply or revert before renaming a port."
          : "Rename a port to update its references. Use a NamedTuple to name outputs."}
      </div>
      {(["input", "output"] as const).map((direction) => (
        <React.Fragment key={direction}>
          <h3 {...stylex.props(s.heading)}>
            {direction === "input" ? "Inputs" : "Outputs"}
          </h3>
          {ports[`${direction}s`].map((port) => {
            const type = port.artifact_type;
            const pending = state.pendingRenames.find(
              (item) =>
                item.direction === direction && item.old_name === port.name,
            );
            const rename = pending ?? {
              direction,
              old_name: port.name,
              new_name: port.name,
            };
            const disabled =
              locked || (!pending && !!state.pendingRenames.length);
            return (
              <div key={port.name} {...stylex.props(s.item)}>
                <Field
                  label={`New name for ${direction} ${port.name}`}
                  description={
                    type && (
                      <span title={artifactTypeKey(type)}>
                        {formatArtifactTypeContract(
                          type,
                          session?.catalog ?? null,
                          port.shape === "many",
                        )}
                      </span>
                    )
                  }
                >
                  <TextInput
                    mono
                    disabled={disabled}
                    value={rename.new_name}
                    onChange={(event) =>
                      dispatch({
                        kind: "editRename",
                        rename: {
                          ...rename,
                          new_name: event.currentTarget.value,
                        },
                      })
                    }
                  />
                </Field>
                <Button
                  size="sm"
                  variant="secondary"
                  aria-label={`Rename ${direction} ${port.name}`}
                  disabled={disabled || !pending?.new_name.trim()}
                  onClick={() => dispatch({ kind: "rename", rename })}
                >
                  Rename
                </Button>
              </div>
            );
          })}
        </React.Fragment>
      ))}
      <PythonLineageHelp />
    </aside>
  );
}

function CodeForm({ editor, compact }: { editor: Editor; compact: boolean }) {
  const { state, dispatch, session, busy, draft } = editor;
  const disabled = busy || !session?.editable;
  const canApply = !disabled && !state.conflict && !state.pendingRenames.length;
  const apply = () => {
    if (canApply) dispatch({ kind: "apply" });
  };
  const size = compact ? "xs" : "sm";
  return (
    <div
      {...stylex.props(
        s.stack,
        compact ? s.compact : s.expanded,
        compact && zoomInk.micro,
      )}
    >
      <div {...stylex.props(s.toolbar)}>
        <Button size={size} disabled={!canApply} onClick={apply}>
          {state.phase === "applying" ? "Applying…" : "Apply"}
        </Button>
        <Button
          size={size}
          variant="secondary"
          disabled={disabled}
          onClick={() => dispatch({ kind: "preview" })}
        >
          {state.phase === "previewing" ? "Checking…" : "Preview"}
        </Button>
        <Button
          size={size}
          variant="ghost"
          disabled={busy || (!draft && !state.conflict)}
          onClick={() => dispatch({ kind: "revert" })}
        >
          Revert
        </Button>
        {compact && (
          <Button
            size="xs"
            variant="ghost"
            aria-expanded={state.expanded}
            onClick={() => dispatch({ kind: "expand", open: true })}
          >
            Expand
          </Button>
        )}
      </div>
      {(draft || state.isStaleSignature) && (
        <div {...stylex.props(s.toolbar)} role="status">
          {draft && <span {...stylex.props(s.badge)}>Unapplied changes</span>}
          {state.isStaleSignature && (
            <span {...stylex.props(s.badge)}>Stale signature</span>
          )}
        </div>
      )}
      <CodeArea
        code={state.draftCode}
        onEdit={(code) => dispatch({ kind: "edit", code })}
        onApply={apply}
        compact={compact}
        readOnly={
          !session?.editable ||
          (busy && state.phase !== "applying") ||
          !!state.pendingRenames.length
        }
        invalid={!!state.diagnostics.length}
      />
      <Details state={state} />
    </div>
  );
}

export function PythonSummary({ source }: { source: PythonEditorSource }) {
  return (
    <pre {...stylex.props(s.stack, s.compact, s.summary, zoomInk.micro)}>
      {source.code}
    </pre>
  );
}

export function PythonEditor({
  nodeId,
  source,
}: {
  nodeId: string;
  source: PythonEditorSource;
}) {
  const editor = usePythonEditor(nodeId, source);
  const { session, state, dispatch } = editor;
  if (!session)
    return (
      <div {...stylex.props(s.stack, s.compact)}>
        <Notice>Save this Project to edit Python code and add inputs.</Notice>
        <PythonSummary source={source} />
      </div>
    );
  return (
    <div {...stylex.props(s.stack)} {...editorEvents} data-config-band="python">
      <CodeForm editor={editor} compact />
      <Dialog
        open={state.expanded}
        onOpenChange={(open) => dispatch({ kind: "expand", open })}
      >
        <DialogContent size="wideSheet">
          <DialogHeader>
            <DialogTitle>Edit Python code</DialogTitle>
          </DialogHeader>
          <DialogBody>
            <div {...stylex.props(s.dialog)}>
              <CodeForm editor={editor} compact={false} />
              <Ports editor={editor} source={source} />
            </div>
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}
