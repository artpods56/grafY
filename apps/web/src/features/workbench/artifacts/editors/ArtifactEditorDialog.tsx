"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { type ArtifactRef, type ArtifactTypeSpec } from "@/lib/api";
import {
  createArtifact,
  createdArtifactToRef,
  fetchArtifactJsonPayload,
} from "@/lib/api/artifacts";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { artifactTypeKey } from "../artifact-type-key";
import { formatArtifactTypeLabel } from "../artifact-type-label";
import {
  initialArtifactEditorDialogState,
  openArtifactEditorDialogEffects,
  reduceArtifactEditorDialog,
  type ArtifactEditorDialogAction,
  type ArtifactEditorDialogEffect,
} from "./artifact-editor-dialog-reducer";
import {
  filterAndGroupArtifactTypes,
  formatArtifactTypeExtensions,
  type ArtifactTypePickerItem,
} from "./artifact-type-picker";
import {
  authorableArtifactTypes,
  getArtifactEditor,
  getDefaultPayloadForType,
  JSON_EDITOR,
  UNSUPPORTED_CREATE_TYPES,
} from "./registry";
import { reviveTableNumber } from "./table-editor-reducer";
import type { ArtifactEditorIntent, ArtifactEditorSession } from "./types";

const s = stylex.create({
  stack: {
    display: "grid",
    gap: tokens.space3,
  },
  toolbar: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    gap: tokens.space3,
    flexWrap: "wrap",
  },
  toolbarLead: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    flexWrap: "wrap",
  },
  typeListScroll: {
    maxHeight: "min(360px, 50vh)",
    overflowY: "auto",
    display: "grid",
    gap: tokens.space3,
    paddingRight: "2px",
  },
  typeGroup: {
    display: "grid",
    gap: "4px",
  },
  typeGroupLabel: {
    margin: 0,
    paddingInline: "8px",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    letterSpacing: "0.04em",
    textTransform: "uppercase",
  },
  typeRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: tokens.space2,
    width: "100%",
    minHeight: "34px",
    paddingBlock: "6px",
    paddingInline: "10px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: "transparent",
    borderRadius: tokens.radiusMd,
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorSurfaceRaised,
    },
    color: {
      default: tokens.colorText,
      ":disabled": tokens.colorTextDisabled,
    },
    fontFamily: "inherit",
    fontSize: tokens.fontSizeSm,
    textAlign: "left",
    cursor: {
      default: "pointer",
      ":disabled": "not-allowed",
    },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  typeRowActive: {
    backgroundColor: tokens.colorSurfaceRaised,
    borderColor: tokens.colorAccentBorder,
  },
  typeRowMeta: {
    flexShrink: 0,
    color: tokens.colorSubtle,
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
    fontSize: tokens.fontSizeXs,
  },
  emptySearch: {
    margin: 0,
    paddingBlock: tokens.space3,
    paddingInline: "8px",
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  pickerFooter: {
    display: "flex",
    justifyContent: "flex-end",
  },
});

function sessionIntent(session: ArtifactEditorSession): ArtifactEditorIntent {
  if (session.kind === "create") return { kind: "create" };
  if (session.kind === "edit") {
    return { kind: "edit", sourceRef: session.sourceRef };
  }
  return { kind: "duplicate", sourceRef: session.sourceRef };
}

function sessionKey(session: ArtifactEditorSession): string {
  if (session.kind === "create") {
    return `create:${session.position.x}:${session.position.y}`;
  }
  if (session.kind === "edit") {
    return `edit:${session.cardId}:${session.sourceRef.artifact_id}`;
  }
  return `duplicate:${session.sourceCardId}:${session.sourceRef.artifact_id}`;
}

function dialogTitle(intent: ArtifactEditorIntent): string {
  if (intent.kind === "create") return "Create artifact";
  if (intent.kind === "edit") return "Edit artifact";
  return "Duplicate and edit";
}

function dialogDescription(intent: ArtifactEditorIntent): string {
  if (intent.kind === "create") {
    return "Author a new artifact and place it on the canvas.";
  }
  if (intent.kind === "edit") {
    return "Save writes a new version and updates this card. Bound nodes switch to it and go stale.";
  }
  return "Save writes a new artifact and places a standalone card beside this one. The original output stays.";
}

function failureMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

export function ArtifactEditorDialog({
  session,
  workspaceId,
  artifactTypes,
  hiddenTypeKeys,
  onSaved,
  onClose,
}: {
  session: ArtifactEditorSession | null;
  workspaceId: string;
  artifactTypes: readonly ArtifactTypeSpec[];
  /** Type keys a new value cannot take here (types of switched-off Packs). */
  hiddenTypeKeys?: ReadonlySet<string>;
  onSaved: (ref: ArtifactRef, session: ArtifactEditorSession) => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={session !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent size="wide">
        {session ? (
          <ArtifactEditorDialogSession
            key={sessionKey(session)}
            session={session}
            workspaceId={workspaceId}
            artifactTypes={artifactTypes}
            hiddenTypeKeys={hiddenTypeKeys}
            onSaved={onSaved}
            onClose={onClose}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function ArtifactEditorDialogSession({
  session,
  workspaceId,
  artifactTypes,
  hiddenTypeKeys,
  onSaved,
  onClose,
}: {
  session: ArtifactEditorSession;
  workspaceId: string;
  artifactTypes: readonly ArtifactTypeSpec[];
  hiddenTypeKeys?: ReadonlySet<string>;
  onSaved: (ref: ArtifactRef, session: ArtifactEditorSession) => void;
  onClose: () => void;
}) {
  const intent = React.useMemo(() => sessionIntent(session), [session]);
  const authorable = React.useMemo(
    () =>
      authorableArtifactTypes(artifactTypes).filter(
        (type) => !hiddenTypeKeys?.has(artifactTypeKey(type.key)),
      ),
    [artifactTypes, hiddenTypeKeys],
  );

  const runEffect = React.useCallback(
    (
      effect: ArtifactEditorDialogEffect,
      dispatch: React.Dispatch<ArtifactEditorDialogAction>,
    ) => {
      if (effect.type === "load") {
        void fetchArtifactJsonPayload(
          effect.workspaceId,
          effect.artifactId,
          undefined,
          session.kind !== "create" &&
            session.sourceRef.artifact_type === "table.data"
            ? reviveTableNumber
            : undefined,
        )
          .then((payload) => dispatch({ type: "loaded", payload }))
          .catch((error: unknown) =>
            dispatch({
              type: "load-failed",
              error: failureMessage(error, "The artifact could not be loaded."),
            }),
          );
        return;
      }
      void createArtifact(effect.workspaceId, {
        artifact_type: effect.artifactType,
        schema_version: effect.schemaVersion,
        payload: effect.payload,
        derived_from_artifact_id: effect.derivedFromArtifactId,
      })
        .then((created) => {
          onSaved(createdArtifactToRef(created), session);
          dispatch({ type: "saved" });
        })
        .catch((error: unknown) =>
          dispatch({
            type: "save-failed",
            error: failureMessage(error, "The artifact could not be saved."),
          }),
        );
    },
    [onSaved, session],
  );

  const initialState = React.useMemo(
    () =>
      initialArtifactEditorDialogState({
        workspaceId,
        intent,
        artifactType:
          intent.kind === "create" ? undefined : intent.sourceRef.artifact_type,
        schemaVersion:
          intent.kind === "create"
            ? undefined
            : intent.sourceRef.schema_version,
      }),
    [intent, workspaceId],
  );
  const [state, dispatch] = useEffectReducer(
    reduceArtifactEditorDialog,
    initialState,
    runEffect,
  );
  const loadStarted = React.useRef(false);

  React.useEffect(() => {
    if (loadStarted.current) return;
    loadStarted.current = true;
    for (const effect of openArtifactEditorDialogEffects(initialState)) {
      runEffect(effect, dispatch);
    }
  }, [dispatch, initialState, runEffect]);

  const spec =
    state.status === "ready" ||
    state.status === "loading" ||
    state.status === "failed"
      ? artifactTypes.find(
          (candidate) =>
            candidate.key.id === state.artifactType &&
            candidate.key.schema_version === state.schemaVersion,
        )
      : undefined;
  const editor =
    state.status === "ready"
      ? getArtifactEditor(state.artifactType, state.schemaVersion, spec)
      : null;
  const specialized = editor && editor !== JSON_EDITOR ? editor : null;
  const rawMode =
    state.status === "ready" && !specialized?.ownsViewToggle && state.rawMode;
  const Editor =
    state.status === "ready"
      ? rawMode || !specialized
        ? JSON_EDITOR.Component
        : specialized.Component
      : null;

  return (
    <>
      <DialogHeader>
        <DialogTitle>{dialogTitle(intent)}</DialogTitle>
        <DialogDescription>{dialogDescription(intent)}</DialogDescription>
      </DialogHeader>
      <DialogBody>
        {state.status === "pick-type" ? (
          <ArtifactTypePicker
            authorable={authorable}
            artifactTypes={artifactTypes}
            onSelect={(type) =>
              dispatch({
                type: "select-type",
                artifactType: type.key.id,
                schemaVersion: type.key.schema_version,
                payload: getDefaultPayloadForType(
                  type.key.id,
                  type.key.schema_version,
                  type,
                ),
              })
            }
            onClose={onClose}
          />
        ) : null}
        {state.status === "loading" ? (
          <Notice tone="neutral">Loading artifact…</Notice>
        ) : null}
        {state.status === "failed" ? (
          <div {...stylex.props(s.stack)}>
            <Notice tone="danger">{state.error}</Notice>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={onClose}
            >
              Close
            </Button>
          </div>
        ) : null}
        {state.status === "ready" && Editor ? (
          <div {...stylex.props(s.stack)}>
            <div {...stylex.props(s.toolbar)}>
              <div {...stylex.props(s.toolbarLead)}>
                {state.intent.kind === "create" ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={state.saving}
                    onClick={() => dispatch({ type: "change-type" })}
                  >
                    ← Change type
                  </Button>
                ) : null}
                <span>
                  {formatArtifactTypeLabel(
                    {
                      id: state.artifactType,
                      schema_version: state.schemaVersion,
                    },
                    artifactTypes,
                  )}
                </span>
              </div>
              {specialized && !specialized.ownsViewToggle ? (
                <SegmentedControl
                  aria-label="Editor mode"
                  size="sm"
                  value={rawMode ? "raw" : "editor"}
                  onValueChange={(value) =>
                    dispatch({
                      type: "set-raw-mode",
                      rawMode: value === "raw",
                    })
                  }
                  options={[
                    { value: "editor", label: specialized.label },
                    { value: "raw", label: "Raw JSON" },
                  ]}
                />
              ) : null}
            </div>
            <Editor
              key={`${state.artifactType}@${state.schemaVersion}:${rawMode ? "raw" : "editor"}`}
              workspaceId={workspaceId}
              artifactType={state.artifactType}
              schemaVersion={state.schemaVersion}
              initialPayload={state.payload}
              saving={state.saving}
              error={state.error}
              onDraftChange={(payload) => dispatch({ type: "draft", payload })}
              onCancel={onClose}
              onSave={(payload) => dispatch({ type: "save", payload })}
            />
          </div>
        ) : null}
      </DialogBody>
    </>
  );
}

function ArtifactTypePicker<T extends ArtifactTypePickerItem>({
  authorable,
  artifactTypes,
  onSelect,
  onClose,
}: {
  authorable: readonly T[];
  artifactTypes: readonly ArtifactTypeSpec[];
  onSelect: (type: T) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const listboxId = React.useId();

  const groups = React.useMemo(
    () => filterAndGroupArtifactTypes(authorable, artifactTypes, query),
    [authorable, artifactTypes, query],
  );
  const flatTypes = React.useMemo(
    () => groups.flatMap((group) => group.types),
    [groups],
  );

  const clampedIndex =
    flatTypes.length === 0 ? -1 : Math.min(activeIndex, flatTypes.length - 1);
  const activeType = clampedIndex >= 0 ? flatTypes[clampedIndex] : undefined;
  const activeOptionId = activeType
    ? `${listboxId}-opt-${artifactTypeKey(activeType.key)}`
    : undefined;

  const handleSearchKeyDown = (
    event: React.KeyboardEvent<HTMLInputElement>,
  ) => {
    if (flatTypes.length === 0) return;
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActiveIndex((current) => (current + 1) % flatTypes.length);
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex(
        (current) => (current - 1 + flatTypes.length) % flatTypes.length,
      );
      return;
    }
    if (
      event.key === "Enter" &&
      activeType &&
      !UNSUPPORTED_CREATE_TYPES.has(artifactTypeKey(activeType.key))
    ) {
      event.preventDefault();
      onSelect(activeType);
    }
  };

  let flatCursor = 0;

  return (
    <div {...stylex.props(s.stack)}>
      {authorable.length === 0 ? (
        <Notice tone="warning">
          This workspace has no authorable artifact types yet.
        </Notice>
      ) : (
        <>
          <TextInput
            type="search"
            autoFocus
            value={query}
            placeholder="Search artifact types…"
            aria-label="Search artifact types"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            onChange={(event) => {
              setQuery(event.target.value);
              setActiveIndex(0);
            }}
            onKeyDown={handleSearchKeyDown}
          />
          <div
            id={listboxId}
            role="listbox"
            aria-label="Artifact type"
            {...stylex.props(s.typeListScroll)}
          >
            {groups.length === 0 ? (
              <p {...stylex.props(s.emptySearch)}>
                No artifact types match &ldquo;{query.trim()}&rdquo;.
              </p>
            ) : (
              groups.map((group) => (
                <div
                  key={group.label}
                  role="group"
                  aria-label={group.label}
                  {...stylex.props(s.typeGroup)}
                >
                  <p {...stylex.props(s.typeGroupLabel)}>{group.label}</p>
                  {group.types.map((type) => {
                    const index = flatCursor++;
                    const key = artifactTypeKey(type.key);
                    const unsupported = UNSUPPORTED_CREATE_TYPES.has(key);
                    const isActive = !unsupported && index === clampedIndex;
                    const label = formatArtifactTypeLabel(
                      type.key,
                      artifactTypes,
                    );
                    const extensions = formatArtifactTypeExtensions(type);
                    return (
                      <button
                        key={key}
                        id={`${listboxId}-opt-${key}`}
                        type="button"
                        role="option"
                        disabled={unsupported}
                        aria-disabled={unsupported || undefined}
                        aria-selected={isActive}
                        title={key}
                        {...stylex.props(
                          s.typeRow,
                          isActive && s.typeRowActive,
                        )}
                        onMouseEnter={() => {
                          if (!unsupported) setActiveIndex(index);
                        }}
                        onClick={() => {
                          if (!unsupported) onSelect(type);
                        }}
                      >
                        <span>
                          {unsupported ? `${label} (not supported yet)` : label}
                        </span>
                        {extensions ? (
                          <span {...stylex.props(s.typeRowMeta)}>
                            {extensions}
                          </span>
                        ) : null}
                      </button>
                    );
                  })}
                </div>
              ))
            )}
          </div>
        </>
      )}
      <div {...stylex.props(s.pickerFooter)}>
        <Button type="button" variant="secondary" size="sm" onClick={onClose}>
          Cancel
        </Button>
      </div>
    </div>
  );
}
