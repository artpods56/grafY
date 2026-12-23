"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import useSWR, { unstable_serialize, useSWRConfig } from "swr";

import { getArtifactTablePage } from "@/lib/api/artifacts";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  CARD_TEXT_BYTES,
  cardTextKey,
  fetchCardText,
} from "../../artifacts/artifact-renderers/card-text";
import {
  useMapFrame,
  useMapFrameRequest,
} from "../../artifacts/geo-map/use-map-frame";
import {
  isPictureCached,
  loadPicture,
  pictureKey,
} from "../../artifacts/preview-queue/load-picture";
import { usePreviewLoad } from "../../artifacts/preview-queue/use-preview-load";
import { isCached, warmCache } from "../../artifacts/preview-queue/warm-cache";
import type { CellExecutionAppendixOutput } from "../cell-contracts";
import {
  sampleSummary,
  tableSample,
  textSample,
  type OutputSample,
} from "./output-preview";

type Source = NonNullable<CellExecutionAppendixOutput["preview"]>;

interface PreviewProps {
  id?: string;
  output: CellExecutionAppendixOutput;
  fallback: string;
  inline?: boolean;
}

const s = stylex.create({
  sample: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    color: tokens.colorMuted,
    fontSize: "10px",
    lineHeight: "14px",
    fontWeight: 400,
    fontVariantNumeric: "tabular-nums",
    textAlign: "left",
  },
  line: {
    opacity: "var(--cell-micro-text-opacity, 1)",
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  text: {
    opacity: "var(--cell-micro-text-opacity, 1)",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    whiteSpace: "normal",
    overflowWrap: "anywhere",
    overflow: "hidden",
  },
  value: {
    opacity: "var(--cell-micro-text-opacity, 1)",
    color: tokens.colorText,
    fontSize: tokens.fontSizeXs,
    fontWeight: 500,
  },
  row: {
    display: "grid",
    gridAutoColumns: "minmax(0, 1fr)",
    gridAutoFlow: "column",
    alignItems: "center",
    columnGap: "5px",
    height: "14px",
  },
  pair: { gridTemplateColumns: "minmax(0, 1fr) 14px minmax(0, 1fr)" },
  arrow: { textAlign: "center", color: tokens.colorSubtle },
  pictures: { display: "flex", gap: "4px", alignItems: "center" },
  picture: {
    display: "block",
    height: "28px",
    maxWidth: "100%",
    minWidth: 0,
    objectFit: "contain",
    borderRadius: tokens.radiusSm,
  },
});

/**
 * What an output line reads from its artifact, once the canvas's preview
 * queue gets to it: the line already names the output, so cards that show
 * nothing yet go first.
 */
function useQueuedSample<K extends readonly unknown[], T>(
  key: K,
  fetcher: (key: K, options: { readonly signal: AbortSignal }) => Promise<T>,
): T | undefined {
  const swr = useSWRConfig();
  usePreviewLoad({
    key: unstable_serialize(key),
    lane: "light",
    ready: isCached(swr, key),
    priority: "detail",
    countedCardId: null,
    run: (signal) => warmCache(swr, key, fetcher, signal),
  });
  // Reads the cache only: the queue is what fills it. A `null` second argument
  // would fall back to the app's fetcher, which sends the key as a path.
  const { data } = useSWR<T>(key, { fetcher: undefined });
  return data;
}

function QueuedPicture({ url, onError }: { url: string; onError: () => void }) {
  const phase = usePreviewLoad({
    key: pictureKey(url),
    lane: "light",
    ready: isPictureCached(url),
    priority: "detail",
    countedCardId: null,
    run: (signal) => loadPicture(url, signal),
  });
  const failed = phase === "failed";
  const reportError = React.useEffectEvent(onError);
  React.useEffect(() => {
    if (failed) reportError();
  }, [failed]);
  return phase === "ready" ? <Picture url={url} onError={onError} /> : null;
}

function Picture({ url, onError }: { url: string; onError: () => void }) {
  return (
    <img /* eslint-disable-line @next/next/no-img-element -- Small authenticated thumbnails or a local map frame. */
      src={url}
      alt=""
      draggable={false}
      onError={onError}
      {...stylex.props(s.picture)}
    />
  );
}

function Sample({
  sample,
  fallback,
  inline,
}: {
  sample: OutputSample | null;
  fallback: string;
  inline?: boolean;
}) {
  if (!sample) return <span data-output-preview="metadata">{fallback}</span>;
  if (inline)
    return (
      <span data-output-preview={sample.kind}>{sampleSummary(sample)}</span>
    );
  if ("text" in sample)
    return (
      <span
        data-output-preview={sample.kind}
        {...stylex.props(s.text, sample.kind === "value" && s.value)}
      >
        {sample.text}
      </span>
    );
  const paired = sample.kind === "pairs";
  return (
    <span data-output-preview={sample.kind}>
      {sample.rows.map((row, index) => (
        <span key={index} {...stylex.props(s.row, paired && s.pair)}>
          {row.map((cell, column) => (
            <React.Fragment key={column}>
              {paired && column === 1 && (
                <span data-output-arrow="" {...stylex.props(s.arrow)}>
                  →
                </span>
              )}
              <span
                title={`${sample.titles[column]} · ${cell}`}
                {...stylex.props(s.line)}
              >
                {cell}
              </span>
            </React.Fragment>
          ))}
        </span>
      ))}
    </span>
  );
}

function TablePreview({
  source,
  artifactId,
  fallback,
  inline,
}: {
  source: Source;
  artifactId: string;
  fallback: string;
  inline?: boolean;
}) {
  const data = useQueuedSample(
    [
      "output-table-sample",
      source.workspaceId,
      artifactId,
      source.columnPair,
    ] as const,
    ([, workspaceId, id, pair], { signal }) =>
      getArtifactTablePage(workspaceId, id, 0, 2, pair ?? [], 48, signal),
  );
  return (
    <Sample
      sample={data ? tableSample(data, source.columnPair) : null}
      fallback={fallback}
      inline={inline}
    />
  );
}

function TextPreview({
  source,
  artifactId,
  fallback,
  inline,
}: {
  source: Source;
  artifactId: string;
  fallback: string;
  inline?: boolean;
}) {
  const data = useQueuedSample(
    cardTextKey(source.workspaceId, artifactId, CARD_TEXT_BYTES),
    fetchCardText,
  );
  const type = source.refs[0]?.artifact_type;
  const sample = React.useMemo(
    () => textSample(data ?? null, type),
    [data, type],
  );
  return <Sample sample={sample} fallback={fallback} inline={inline} />;
}

function Pictures({
  urls,
  fallback,
  kind,
}: {
  urls: readonly string[];
  fallback: string;
  kind: "image" | "map";
}) {
  const [failed, setFailed] = React.useState<readonly string[]>([]);
  const visible = urls.filter((url) => !failed.includes(url));
  // A map frame is a picture drawn in this tab: there is nothing to load.
  const PictureSlot = kind === "map" ? Picture : QueuedPicture;
  if (!visible.length) return <Sample sample={null} fallback={fallback} />;
  return (
    <span data-output-preview={kind} {...stylex.props(s.pictures)}>
      {visible.map((url, index) => (
        <PictureSlot
          key={`${index}:${url}`}
          url={url}
          onError={() => setFailed((current) => [...current, url])}
        />
      ))}
    </span>
  );
}

function MapPreview({
  workspaceId,
  artifactId,
  fallback,
}: {
  workspaceId: string;
  artifactId: string;
  fallback: string;
}) {
  const frame = useMapFrame(artifactId);
  useMapFrameRequest(
    frame === undefined
      ? { workspaceId, artifactId, width: 360, height: 180, fresh: false }
      : null,
    { priority: "detail" },
  );
  if (!frame) return <Sample sample={null} fallback={fallback} />;
  return <Pictures urls={[frame]} fallback={fallback} kind="map" />;
}

function VisiblePreview({
  source,
  fallback,
  inline,
}: {
  source: Source;
  fallback: string;
  inline?: boolean;
}) {
  const first = source.refs[0];
  if (!first) return <Sample sample={null} fallback={fallback} />;
  const artifactId = first.artifact_id;
  if (source.thumbnails.length)
    return inline ? (
      <Sample sample={null} fallback={fallback} />
    ) : (
      <Pictures urls={source.thumbnails} fallback={fallback} kind="image" />
    );
  if (source.kind === "map")
    return inline ? (
      <Sample sample={null} fallback={fallback} />
    ) : (
      <MapPreview
        workspaceId={source.workspaceId}
        artifactId={artifactId}
        fallback={fallback}
      />
    );
  if (source.kind === "table")
    return (
      <TablePreview
        source={source}
        artifactId={artifactId}
        fallback={fallback}
        inline={inline}
      />
    );
  if (
    source.kind === "file" ||
    source.kind === "html-page" ||
    source.kind === "image" ||
    source.kind === "tiff" ||
    source.kind === "pdf"
  ) {
    return <Sample sample={null} fallback={fallback} />;
  }
  if (!inline && source.refs.length > 1) {
    return (
      <span data-output-preview="collection">
        {source.refs.slice(0, 2).map((ref, index) => (
          <span key={`${index}:${ref.artifact_id}`} {...stylex.props(s.line)}>
            <TextPreview
              source={source}
              artifactId={ref.artifact_id}
              fallback={index ? "" : fallback}
              inline
            />
          </span>
        ))}
      </span>
    );
  }
  return (
    <TextPreview
      source={source}
      artifactId={artifactId}
      fallback={fallback}
      inline={inline}
    />
  );
}

/** Only visible rows read content, including when a long tray scrolls inside a card. */
export function CellOutputPreview({
  id,
  output,
  fallback,
  inline,
}: PreviewProps) {
  const element = React.useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = React.useState(
    typeof IntersectionObserver === "undefined",
  );
  React.useEffect(() => {
    const target = element.current;
    if (!target || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) =>
      setVisible(Boolean(entry?.isIntersecting)),
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, []);
  return (
    <span id={id} ref={element} {...stylex.props(!inline && s.sample)}>
      {visible && output.preview ? (
        <VisiblePreview
          source={output.preview}
          fallback={fallback}
          inline={inline}
        />
      ) : (
        <Sample sample={null} fallback={fallback} />
      )}
    </span>
  );
}
