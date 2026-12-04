"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { FolderOpen, Plus, Upload } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Surface } from "@/components/ui/surface";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

/**
 * The first step on a canvas with nothing on it yet (§4 F10): "Start with your
 * sources" · Add files · Choose from Library · Add a step. It renders in the
 * canvas host's overlay slot, which paints above the frost veil.
 *
 * It sits in a layer that ignores the pointer, so the card turns the pointer
 * back on for itself, stops `pointerdown` (so a press never pans) and keeps a
 * file drop on it here.
 */
export function EmptyCanvasStarter({
  status,
  onFiles,
  onChooseFromLibrary,
  onAddStep,
}: {
  status: string | null;
  onFiles: (files: readonly File[]) => void;
  onChooseFromLibrary: () => void;
  onAddStep: () => void;
}) {
  const fileInputRef = React.useRef<HTMLInputElement>(null);
  const busy = status !== null;

  const takeFiles = (files: readonly File[]) => {
    if (busy || files.length === 0) return;
    onFiles(files);
  };

  return (
    <Surface tone="floating" padding="md" shape="lg" xstyle={styles.panel}>
      <div
        data-cell-canvas-chrome="true"
        {...stylex.props(styles.card)}
        onPointerDown={(event) => event.stopPropagation()}
        onDragOver={(event) => {
          if (!carriesFiles(event.dataTransfer)) return;
          event.preventDefault();
          event.stopPropagation();
          event.dataTransfer.dropEffect = "copy";
        }}
        onDrop={(event) => {
          const files = Array.from(event.dataTransfer.files);
          if (files.length === 0) return;
          event.preventDefault();
          event.stopPropagation();
          takeFiles(files);
        }}
      >
        <h2 {...stylex.props(styles.title)}>{t("canvas.empty.title")}</h2>
        <p {...stylex.props(styles.body)}>{t("canvas.empty.body")}</p>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          hidden
          tabIndex={-1}
          onChange={(event) => {
            const picked = Array.from(event.target.files ?? []);
            event.target.value = "";
            takeFiles(picked);
          }}
        />
        <div {...stylex.props(styles.actions)}>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => fileInputRef.current?.click()}
          >
            <Upload size={14} aria-hidden="true" />
            {t("canvas.empty.addFiles")}
          </Button>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={onChooseFromLibrary}
          >
            <FolderOpen size={14} aria-hidden="true" />
            {t("canvas.empty.fromLibrary")}
          </Button>
          <Button type="button" variant="ghost" size="sm" onClick={onAddStep}>
            <Plus size={14} aria-hidden="true" />
            {t("canvas.empty.addStep")}
          </Button>
        </div>
        {status ? (
          <p role="status" {...stylex.props(styles.status)}>
            {status}
          </p>
        ) : null}
      </div>
    </Surface>
  );
}

function carriesFiles(dataTransfer: DataTransfer): boolean {
  return Array.from(dataTransfer.types).includes("Files");
}

const styles = stylex.create({
  panel: {
    pointerEvents: "auto",
    width: "min(440px, calc(100% - 48px))",
  },
  card: {
    display: "grid",
    justifyItems: "center",
    gap: "10px",
    textAlign: "center",
  },
  title: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: tokens.fontSizeMd,
    fontWeight: 600,
  },
  body: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
    lineHeight: 1.45,
  },
  actions: {
    display: "flex",
    flexWrap: "wrap",
    justifyContent: "center",
    gap: "8px",
    marginTop: "4px",
  },
  status: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
});
