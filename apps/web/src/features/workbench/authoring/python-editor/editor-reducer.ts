import type {
  PythonApplyResponse,
  PythonDiagnostic,
  PythonPreview,
  PythonRenamePortRequest,
} from "@/lib/api/contract";
import type { EffectReducer } from "@/lib/state/effect-reducer";

export type PythonSource = { code: string; sha256: string; manifest: string };
type Head = Pick<PythonPreview, "sequence" | "room_epoch">;
type Rename = Pick<
  PythonRenamePortRequest,
  "direction" | "old_name" | "new_name"
>;
const idle = { phase: "idle", submittedCode: null } as const;
type Phase =
  | typeof idle
  | { phase: "previewing" }
  | { phase: "applying"; submittedCode: string }
  | { phase: "renaming" };
export type State = Phase & {
  requestId: number;
  syncedHead: (Head & { fromApply?: true }) | null;
  draftCode: string;
  appliedCode: string;
  appliedSha256: string;
  appliedManifest: string;
  checkedSha256: string | null;
  checkedManifest: string | null;
  isDirty: boolean;
  isStaleSignature: boolean;
  previewResult: PythonPreview | null;
  diagnostics: readonly PythonDiagnostic[];
  expanded: boolean;
  pendingRenames: readonly Rename[];
  error: string | null;
  conflict: boolean;
};

export type Action =
  | { kind: "edit"; code: string }
  | { kind: "sync"; source: PythonSource; head: Head | null }
  | { kind: "hash"; code: string; sha256: string }
  | { kind: "expand"; open: boolean }
  | { kind: "editRename"; rename: Rename }
  | { kind: "rename"; rename: Rename }
  | { kind: "preview" | "apply" | "revert" }
  | { kind: "previewed"; requestId: number; result: PythonPreview }
  | { kind: "applied"; requestId: number; result: PythonApplyResponse }
  | {
      kind: "failed";
      requestId: number;
      message: string;
      diagnostics: readonly PythonDiagnostic[];
      conflict: boolean;
    };

export type Effect = { requestId: number } & (
  | { kind: "preview"; code: string }
  | { kind: "apply"; code: string; previewHead?: Head }
  | { kind: "rename"; rename: Rename }
);

// JSON object key order is immaterial, but port order is part of the signature.
export function canonicalManifest(ports: unknown): string {
  return JSON.stringify(ports ?? null, (_, value: unknown) => {
    if (!value || typeof value !== "object" || Array.isArray(value))
      return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    );
  });
}

function signature(
  { sha256, manifest }: PythonSource,
  checkedSha256: string | null,
  checkedManifest: string | null,
) {
  return {
    appliedSha256: sha256,
    appliedManifest: manifest,
    checkedSha256,
    checkedManifest,
    isStaleSignature:
      !sha256 ||
      (checkedSha256 !== null && checkedSha256 !== sha256) ||
      (checkedManifest !== null && checkedManifest !== manifest),
  };
}

export function initialEditor(
  source: PythonSource,
  head: Head | null = null,
): State {
  return {
    ...idle,
    requestId: 0,
    syncedHead: head,
    appliedCode: source.code,
    ...signature(source, null, null),
    draftCode: source.code,
    isDirty: false,
    previewResult: null,
    diagnostics: [],
    expanded: false,
    pendingRenames: [],
    error: null,
    conflict: false,
  };
}

const changedMessage =
  "The saved code changed. Preview your draft against the latest version or revert to the saved code.";

export const editorReducer: EffectReducer<State, Action, Effect> = (
  state,
  action,
  exec,
) => {
  if ("requestId" in action && action.requestId !== state.requestId)
    return state;
  const saved = {
    code: state.appliedCode,
    sha256: state.appliedSha256,
    manifest: state.appliedManifest,
  };
  switch (action.kind) {
    case "expand":
      return { ...state, expanded: action.open };
    case "hash":
      if (state.appliedCode !== action.code) return state;
      return {
        ...state,
        ...signature(saved, action.sha256, state.checkedManifest),
      };
    case "sync": {
      const { source, head } = action;
      const previous = state.syncedHead;
      const sameRoom = previous?.room_epoch === head?.room_epoch;
      // The room head can arrive before its canvas source. Only a mutation
      // response already has authoritative source for that exact sequence.
      if (previous?.fromApply && !head) return state;
      if (sameRoom && head && previous) {
        if (head.sequence < previous.sequence) return state;
        if (previous.fromApply && head.sequence === previous.sequence)
          return state;
      }
      const sameCode = saved.code === source.code;
      if (
        sameCode &&
        saved.sha256 === source.sha256 &&
        saved.manifest === source.manifest
      ) {
        if (sameRoom && previous?.sequence === head?.sequence) return state;
        return { ...state, syncedHead: head };
      }
      const preserve = state.isDirty && state.draftCode !== source.code;
      const ownApply =
        state.phase === "applying" && state.submittedCode === source.code;
      const conflict =
        (preserve && !ownApply) ||
        (state.phase !== "renaming" && state.pendingRenames.length > 0);
      // A room update invalidates a preview. Mutations still need their own reply.
      const synced =
        state.phase === "previewing" ? { ...state, ...idle } : state;
      return {
        ...synced,
        ...signature(
          source,
          sameCode ? state.checkedSha256 : null,
          sameCode ? state.checkedManifest : null,
        ),
        appliedCode: source.code,
        syncedHead: head,
        draftCode: preserve ? state.draftCode : source.code,
        isDirty: preserve,
        previewResult: null,
        diagnostics: [],
        error: conflict ? changedMessage : null,
        conflict,
      };
    }
    case "failed":
      if (state.phase === "idle") return state;
      return {
        ...state,
        ...idle,
        isDirty: state.draftCode !== state.appliedCode,
        error: action.message,
        diagnostics:
          state.phase === "applying" && state.submittedCode !== state.draftCode
            ? []
            : action.diagnostics,
        conflict: state.conflict || action.conflict,
        previewResult: null,
      };
    case "previewed": {
      if (state.phase !== "previewing") return state;
      const { result } = action;
      const checksSaved =
        !state.isDirty ||
        result.code_sha256 === (state.checkedSha256 ?? saved.sha256);
      const manifest =
        checksSaved && result.valid && result.ports
          ? canonicalManifest(result.ports)
          : state.checkedManifest;
      return {
        ...state,
        ...idle,
        previewResult: result,
        diagnostics: result.diagnostics,
        conflict: false,
        error: null,
        ...signature(
          saved,
          state.checkedSha256 ?? (state.isDirty ? null : result.code_sha256),
          manifest,
        ),
      };
    }
    case "applied": {
      if (state.phase !== "applying" && state.phase !== "renaming")
        return state;
      const { code, ...preview } = action.result;
      const { code_sha256, ports, sequence, room_epoch } = preview;
      const head = state.syncedHead;
      if (
        head &&
        (head.room_epoch !== room_epoch || head.sequence > sequence)
      ) {
        return { ...state, ...idle, pendingRenames: [] };
      }
      const preserve =
        state.phase === "applying" &&
        state.draftCode !== state.submittedCode &&
        state.draftCode !== code;
      const source = {
        code,
        sha256: code_sha256,
        manifest: canonicalManifest(ports),
      };
      return {
        ...initialEditor(source),
        syncedHead: { sequence, room_epoch, fromApply: true },
        checkedSha256: code_sha256,
        checkedManifest: source.manifest,
        requestId: state.requestId,
        expanded: state.expanded,
        draftCode: preserve ? state.draftCode : code,
        isDirty: preserve,
        previewResult: preserve
          ? null
          : { ...preview, valid: true, diagnostics: [] },
      };
    }
    case "edit":
      if (state.phase !== "idle" && state.phase !== "applying") return state;
      return {
        ...state,
        draftCode: action.code,
        // Typing the old saved code is still an edit against the pending save.
        isDirty:
          action.code !== state.appliedCode ||
          (state.phase === "applying" && action.code !== state.submittedCode),
        error: state.conflict ? changedMessage : null,
        diagnostics: [],
        previewResult: null,
        pendingRenames: [],
      };
  }
  if (state.phase !== "idle") return state;
  const requestId = state.requestId + 1;
  switch (action.kind) {
    case "revert":
      return {
        ...state,
        draftCode: state.appliedCode,
        isDirty: false,
        previewResult: null,
        pendingRenames: [],
        diagnostics: [],
        error: null,
        conflict: false,
      };
    case "preview":
      exec({ kind: "preview", requestId, code: state.draftCode });
      return { ...state, requestId, phase: "previewing", error: null };
    case "apply": {
      if (state.conflict || state.pendingRenames.length) return state;
      // An intervening connection can change the impact even when the code is unchanged.
      const preview = state.previewResult;
      exec({
        kind: "apply",
        requestId,
        code: state.draftCode,
        ...(preview
          ? {
              previewHead: {
                sequence: preview.sequence,
                room_epoch: preview.room_epoch,
              },
            }
          : {}),
      });
      return {
        ...state,
        requestId,
        phase: "applying",
        submittedCode: state.draftCode,
        error: null,
      };
    }
    case "editRename": {
      if (state.isDirty) return state;
      const rename = action.rename;
      const pendingRenames = state.pendingRenames.filter(
        (r) =>
          r.direction !== rename.direction || r.old_name !== rename.old_name,
      );
      if (rename.old_name !== rename.new_name) pendingRenames.push(rename);
      return { ...state, pendingRenames, diagnostics: [], error: null };
    }
    case "rename":
      if (state.isDirty || state.conflict || !action.rename.new_name.trim())
        return state;
      exec({ kind: "rename", requestId, rename: action.rename });
      return { ...state, requestId, phase: "renaming", error: null };
  }
};
