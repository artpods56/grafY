"use client";
import {
  useMemo,
  useReducer,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { createPortal } from "react-dom";
import * as stylex from "@stylexjs/stylex";
import { Crop, Hand } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import { t } from "@/lib/i18n";
import type { ArtifactRef } from "@/lib/api/contract";
import { tokens } from "@/lib/stylex/tokens.stylex";
import type { AreaEditor } from "../../../authoring/tiff-window-context";
import { useCanvasCallback } from "../../../authoring/useCanvasCallback";
import {
  areaProblem,
  reduceArea,
  wholePage,
  type AreaAction,
  type AreaDraft,
} from "../../tiff-window";
import { visibleFrame, sameArea } from "../../image-frame";
import type { VirtualRaster } from "../../virtual-raster";
import { TiffArtifactView } from "../../TiffArtifactView";
import { usePaneChrome } from "../pane-chrome-context";
import type { PaneChromeSlots } from "../chrome-types";

const s = stylex.create({
  fill: { width: "100%", height: "100%", minHeight: 0, position: "relative" },
  host: { containerType: "inline-size", width: "100%", minWidth: 0 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: 4,
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    height: 24,
  },
  title: {
    display: { default: "flex", "@container (max-width: 419px)": "none" },
    gap: 6,
    alignItems: "center",
    minWidth: 0,
  },
  text: { overflow: "hidden", textOverflow: "ellipsis" },
  spacer: { flexGrow: 1 },
  whole: { minWidth: 82 },
  labels: { display: "grid" },
  label: { gridArea: "1 / 1" },
  fields: {
    display: { default: "flex", "@container (max-width: 859px)": "none" },
    gap: 6,
    minWidth: 372,
    alignItems: "center",
  },
  field: { display: "flex", alignItems: "center", gap: 3 },
  input: { width: 56 },
  muted: { color: tokens.colorMuted },
  error: {
    display: "flex",
    gap: 8,
    alignItems: "center",
    justifyContent: "center",
    height: "100%",
  },
});
type Field = Extract<AreaAction, { type: "set" }>["field"];
function AreaField({
  field,
  value,
  set,
  muted,
  disabled,
}: {
  field: Field;
  value?: number;
  set: (n: number) => void;
  muted: boolean;
  disabled: boolean;
}) {
  const [text, edit] = useState<string | null>(null);
  function commit() {
    if (text?.trim() && Number.isFinite(Number(text))) set(Number(text));
    edit(null);
  }
  function key(e: KeyboardEvent<HTMLInputElement>) {
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      edit(null);
    }
    if (e.key === "Enter") {
      e.preventDefault();
      commit();
    }
    if (e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      const base = Number(text?.trim() || value);
      edit(null);
      if (Number.isFinite(base))
        set(base + (e.key === "ArrowUp" ? 1 : -1) * (e.shiftKey ? 10 : 1));
    }
  }
  return (
    <label {...stylex.props(s.field)}>
      {t(`area.${field}`)}
      <TextInput
        size="dense"
        inputMode="numeric"
        xstyle={[s.input, muted && s.muted]}
        value={text ?? String(value ?? "")}
        disabled={disabled}
        onChange={(e) => edit(e.currentTarget.value)}
        onBlur={commit}
        onKeyDown={key}
        onKeyUp={(e) => e.stopPropagation()}
      />
    </label>
  );
}
const noop = () => {};
export function TiffAreaEditor({
  workspaceId,
  artifact,
  title,
  editor,
  descriptor,
  descriptorError,
  retryDescriptor,
}: {
  workspaceId: string;
  artifact: ArtifactRef;
  title: string;
  editor: AreaEditor;
  descriptor?: VirtualRaster;
  descriptorError?: unknown;
  retryDescriptor: () => Promise<unknown>;
}) {
  const virtual = artifact.artifact_type === "image.virtual_raster";
  const waiting = virtual && !descriptor;
  const parent = descriptor?.window;
  // Focus the drawing surface once, even though each page mounts a new overlay.
  const initialFocusTakenRef = useRef(false);
  const [draft, dispatch] = useReducer(reduceArea, {
    phase: "loading",
    page: editor.seed?.page ?? editor.page,
    seed: editor.seed,
  } satisfies AreaDraft);
  const [tool, setTool] = useState<"area" | "hand">("area");
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  const [fields, setFields] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const page = parent?.page ?? draft.page;
  if (page !== draft.page)
    dispatch({
      type: "page",
      page,
      seed: editor.seed ? { ...editor.seed, page } : null,
    });
  const ready = draft.phase === "ready" ? draft : null;
  const loading = !ready;
  const whole = !!ready && !ready.window;
  const kind = loading
    ? "page"
    : parent
      ? "area"
      : size && !sameArea(ready.frame, wholePage(page, size))
        ? "map"
        : "page";
  const applyArea =
    ready && !ready.drag && !areaProblem(draft)
      ? () => editor.apply(ready.window ?? ready.bounds, !ready.window)
      : undefined;
  const cancel = useCanvasCallback(() => {
    if (ready?.drag) dispatch({ type: "interrupt" });
    else editor.cancel();
  });
  const fieldsSlot = useMemo(
    () => <div ref={setFields} {...stylex.props(s.fields)} />,
    [],
  );
  const slots = useMemo<PaneChromeSlots>(
    () => ({
      subHeader: <div ref={setHeader} {...stylex.props(s.host)} />,
      toolRail: [
        {
          id: "area",
          onEscape: cancel,
          items: [
            {
              id: "area",
              label: t("area.draw"),
              icon: Crop,
              active: tool === "area",
              disabled: loading,
              onSelect: () => setTool("area"),
            },
            {
              id: "hand",
              label: t("area.hand"),
              icon: Hand,
              active: tool === "hand",
              disabled: loading,
              onSelect: () => setTool("hand"),
            },
          ],
        },
      ],
      viewportBar: waiting
        ? {
            onEscape: cancel,
            pagination: {
              label: t("area.page", { page: page + 1, total: "–" }),
              extra: fieldsSlot,
              canPrev: false,
              canNext: false,
              onPrev: noop,
              onNext: noop,
            },
            trailing: (
              <Button size="xs" variant="ghost" disabled>
                {t("area.go")}
              </Button>
            ),
            zoom: {
              canFit: false,
              canZoomIn: false,
              canZoomOut: false,
              onFit: noop,
              onZoomIn: noop,
              onZoomOut: noop,
            },
          }
        : undefined,
    }),
    [cancel, fieldsSlot, loading, page, tool, waiting],
  );
  usePaneChrome(slots);
  const preview = useMemo(
    () => (virtual ? { virtual: true, area: parent ?? undefined } : undefined),
    [virtual, parent],
  );
  const values = ready?.window ?? ready?.bounds;
  function key(e: KeyboardEvent) {
    e.stopPropagation();
    if (e.key === "Escape") cancel();
  }
  return (
    <div {...stylex.props(s.fill)}>
      {header &&
        createPortal(
          <div
            {...stylex.props(s.row)}
            onKeyDown={key}
            onKeyUp={(e) => e.stopPropagation()}
          >
            <span {...stylex.props(s.title)}>
              <Crop size={14} />
              <span {...stylex.props(s.text)}>
                {t("area.title", { title })}
              </span>
            </span>
            <span {...stylex.props(s.spacer)} />
            <Button
              size="xs"
              xstyle={s.whole}
              aria-pressed={whole}
              variant={whole ? "secondary" : "ghost"}
              disabled={loading || !!ready?.drag}
              onClick={() => dispatch({ type: "toggleWhole" })}
            >
              {t(`area.whole.${kind}`)}
            </Button>
            <Button size="xs" variant="ghost" onClick={editor.cancel}>
              {t("area.cancel")}
            </Button>
            <Button
              size="xs"
              variant="primary"
              disabled={!applyArea}
              onClick={applyArea}
              aria-label={whole ? t(`area.use.${kind}`) : t("area.use")}
            >
              <span {...stylex.props(s.labels)}>
                <span
                  {...stylex.props(s.label)}
                  style={{ visibility: whole ? "hidden" : "visible" }}
                >
                  {t("area.use")}
                </span>
                <span
                  {...stylex.props(s.label)}
                  style={{ visibility: whole ? "visible" : "hidden" }}
                >
                  {t(`area.use.${kind}`)}
                </span>
              </span>
            </Button>
          </div>,
          header,
        )}
      {fields &&
        createPortal(
          <>
            {(["col", "row", "width", "height"] as const).map((field) => (
              <AreaField
                key={field}
                field={field}
                value={values?.[field]}
                muted={whole}
                disabled={loading || !!ready?.drag}
                set={(value) => dispatch({ type: "set", field, value })}
              />
            ))}
          </>,
          fields,
        )}
      {waiting ? (
        descriptorError ? (
          <div
            role="alert"
            {...stylex.props(s.error)}
            onKeyDown={key}
            onKeyUp={(e) => e.stopPropagation()}
          >
            {t("area.failed")}
            <Button
              size="xs"
              onClick={() => void retryDescriptor().catch(noop)}
            >
              {t("area.retry")}
            </Button>
          </div>
        ) : null
      ) : (
        <TiffArtifactView
          workspaceId={workspaceId}
          artifactId={artifact.artifact_id}
          name={title}
          preview={preview}
          pagination={{
            page,
            onChange: (next) => {
              initialFocusTakenRef.current = true;
              dispatch({
                type: "page",
                page: next,
                seed: editor.seed?.page === next ? editor.seed : null,
              });
            },
          }}
          onInfo={(info, index) => {
            setSize(info);
            dispatch({
              type: "ready",
              page: index,
              bounds: parent ?? wholePage(index, info),
              frame: visibleFrame(info, index, parent),
            });
          }}
          areaSession={{
            draft,
            dispatch,
            look: "solid",
            tool,
            fieldsSlot,
            initialFocusTakenRef,
            onUse: applyArea,
            onCancel: editor.cancel,
          }}
        />
      )}
    </div>
  );
}
