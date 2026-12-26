"use client";

import * as React from "react";
import {
  applyPythonCode,
  previewPythonCode,
  pythonFailure,
  renamePythonPort,
} from "@/lib/api/python-nodes";
import { useEffectReducer } from "@/lib/state";
import { ConfigDraftTrackerContext } from "../../config-ui/CommitOnBlur";
import {
  editorReducer,
  initialEditor,
  type Action,
  type Effect,
  type PythonSource,
} from "./editor-reducer";
import { PythonContext } from "./use-python-authoring";

export function usePythonEditor(
  nodeId: string,
  { code, sha256, manifest }: PythonSource,
) {
  const session = React.useContext(PythonContext);
  const tracker = React.useContext(ConfigDraftTrackerContext);
  const mounted = React.useRef(false);
  React.useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = async (effect: Effect, dispatch: React.Dispatch<Action>) => {
    const { requestId } = effect;
    if (!session?.editable) {
      dispatch({
        kind: "failed",
        requestId,
        message: "Wait for the Project to sync before editing.",
        diagnostics: [],
        conflict: false,
      });
      return;
    }
    const { workspaceId, projectId, observed, refresh } = session;
    const address = { workspaceId, projectId, nodeId };
    try {
      if (effect.kind === "preview") {
        const result = await previewPythonCode(address, { code: effect.code });
        if (!mounted.current) return;
        if (
          result.sequence !== observed.observed_sequence ||
          result.room_epoch !== observed.observed_room_epoch
        ) {
          refresh();
          dispatch({
            kind: "failed",
            requestId,
            message: "The Project changed. Preview again after it syncs.",
            conflict: true,
            diagnostics: [],
          });
        } else dispatch({ kind: "previewed", requestId, result });
        return;
      }
      const result =
        effect.kind === "apply"
          ? await applyPythonCode(address, {
              code: effect.code,
              observed_sequence:
                effect.previewHead?.sequence ?? observed.observed_sequence,
              observed_room_epoch:
                effect.previewHead?.room_epoch ?? observed.observed_room_epoch,
            })
          : await renamePythonPort(address, { ...effect.rename, ...observed });
      if (!mounted.current) return;
      dispatch({ kind: "applied", requestId, result });
      refresh();
    } catch (error) {
      if (!mounted.current) return;
      const failure = pythonFailure(error);
      if (failure.conflict) refresh();
      dispatch({ kind: "failed", requestId, ...failure });
    }
  };
  const sequence = session?.observed.observed_sequence;
  const room_epoch = session?.observed.observed_room_epoch;
  const head = React.useMemo(
    () => (sequence != null && room_epoch ? { sequence, room_epoch } : null),
    [sequence, room_epoch],
  );
  const [state, dispatch] = useEffectReducer(
    editorReducer,
    () => initialEditor({ code, sha256, manifest }, head),
    run,
    { flush: "sync" },
  );
  React.useLayoutEffect(() => {
    dispatch({ kind: "sync", source: { code, sha256, manifest }, head });
  }, [code, sha256, manifest, head, dispatch]);

  React.useEffect(() => {
    if (!globalThis.crypto?.subtle) return;
    let active = true;
    void crypto.subtle
      .digest("SHA-256", new TextEncoder().encode(code))
      .then((bytes) => {
        if (!active) return;
        const hash = Array.from(new Uint8Array(bytes), (n) =>
          n.toString(16).padStart(2, "0"),
        ).join("");
        dispatch({ kind: "hash", code, sha256: hash });
      });
    return () => {
      active = false;
    };
  }, [code, sha256, dispatch]);

  const busy = state.phase !== "idle";
  const draft = state.isDirty || state.pendingRenames.length > 0;
  const hold = session?.hold;
  React.useLayoutEffect(() => {
    if (!draft && !busy) return;
    hold?.(nodeId, true);
    return () => hold?.(nodeId, false);
  }, [draft, busy, hold, nodeId]);
  const keepOpen = draft || busy || state.expanded || !!state.error;
  React.useLayoutEffect(() => {
    if (!keepOpen) return;
    const key = `python:${nodeId}`;
    tracker?.(key, true);
    return () => tracker?.(key, false);
  }, [tracker, keepOpen, nodeId]);
  return { state, dispatch, session, busy, draft };
}
