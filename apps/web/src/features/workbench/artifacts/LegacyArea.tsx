import { useReducer } from "react";
import { X } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { TiffAreaOverlay, type TiffWindowSelection } from "./TiffAreaOverlay";
import {
  areaProblem,
  exceedsSingleCropLimit,
  reduceArea,
  singleCropError,
  wholePage,
} from "./tiff-window";
import { visibleFrame } from "./image-frame";
import type { AreaViewer } from "./use-area-camera";
import type { ImageInfo } from "@/lib/api/contract";

export function LegacyArea({
  selection,
  page,
  close,
  ready,
  size,
  ...viewer
}: AreaViewer & {
  size: ImageInfo;
  selection: TiffWindowSelection;
  page: number;
  close: () => void;
  ready: boolean;
}) {
  const [draft, dispatch] = useReducer(reduceArea, null, () =>
    reduceArea(
      { phase: "loading", page, seed: selection.window },
      {
        type: "ready",
        page,
        bounds: selection.bounds ?? wholePage(page, size),
        frame: visibleFrame(size, page),
      },
    ),
  );
  const area = draft.phase === "ready" ? draft.window : null;
  const over = selection.singleCrop && area && exceedsSingleCropLimit(area);
  const save =
    ready &&
    area &&
    !over &&
    !areaProblem(draft) &&
    draft.phase === "ready" &&
    !draft.drag
      ? () => {
          selection.onChange?.(area);
          close();
        }
      : undefined;
  const strip = (
    <>
      <Button size="xs" disabled={!save} onClick={save}>
        {selection.saveLabel ?? t("area.saveDetection")}
      </Button>
      <IconButton size="xs" label={t("area.clear")} onClick={close}>
        <X size={14} />
      </IconButton>
      {over && area && <div role="status">{singleCropError(area)}</div>}
    </>
  );
  return (
    <TiffAreaOverlay
      {...viewer}
      size={size}
      session={{
        draft,
        dispatch,
        look: "solid",
        tool: "area",
        strip,
        onUse: save,
        onCancel: close,
      }}
    />
  );
}
