"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { HtmlPageFill } from "../../artifact-renderers/html-page-fill";
import { useHtmlPage } from "../../artifact-renderers/html-page";
import { usePaneChrome } from "../pane-chrome-context";
import type { PaneChromeSlots } from "../chrome-types";
import type {
  ArtifactPaneRendererProps,
  ArtifactPresentationEntry,
} from "../types";
import { presentationMetadata } from "./metadata-by-id";

const s = stylex.create({
  fill: {
    width: "100%",
    height: "100%",
    minHeight: 0,
  },
  sources: {
    display: "grid",
    gap: tokens.space2,
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  source: {
    display: "grid",
    gap: "2px",
    minWidth: 0,
  },
  name: {
    color: tokens.colorTextEmphasis,
    fontWeight: 600,
  },
  message: {
    margin: 0,
    color: tokens.colorMuted,
  },
});

function HtmlPagePaneRenderer({
  workspaceId,
  artifact,
}: ArtifactPaneRendererProps) {
  const { data, mutate } = useHtmlPage(workspaceId, artifact.artifact_id);
  const [source, setSource] = React.useState(false);
  const [sourcesOpen, setSourcesOpen] = React.useState(true);
  const showSource = React.useCallback(() => setSource(true), []);
  const showHtml = React.useCallback(() => setSource(false), []);
  const reload = React.useCallback(() => {
    void mutate();
  }, [mutate]);
  const closeSources = React.useCallback(() => setSourcesOpen(false), []);
  const slots = React.useMemo<PaneChromeSlots>(() => {
    const failures =
      data?.status === "sources"
        ? data.failures
        : data?.status === "ready" || data?.status === "template"
          ? data.shortfalls.map((message) => ({ name: "Page", message }))
          : [];
    const inspector =
      sourcesOpen && failures.length > 0
        ? {
            title: "Sources",
            onClose: closeSources,
            body: (
              <ul {...stylex.props(s.sources)}>
                {failures.map((failure) => (
                  <li
                    key={`${failure.name}:${failure.message}`}
                    {...stylex.props(s.source)}
                  >
                    <span {...stylex.props(s.name)}>{failure.name}</span>
                    <p {...stylex.props(s.message)}>{failure.message}</p>
                  </li>
                ))}
              </ul>
            ),
          }
        : null;
    return {
      headerTools: (
        <>
          <Button
            size="xs"
            variant={source ? "ghost" : "secondary"}
            pressed={!source}
            onClick={showHtml}
          >
            HTML
          </Button>
          <Button
            size="xs"
            variant={source ? "secondary" : "ghost"}
            pressed={source}
            onClick={showSource}
          >
            Source
          </Button>
          <Button size="xs" variant="ghost" onClick={reload}>
            Reload
          </Button>
        </>
      ),
      inspector,
    };
  }, [closeSources, data, reload, showHtml, showSource, source, sourcesOpen]);
  usePaneChrome(slots);
  return (
    <div {...stylex.props(s.fill)}>
      <HtmlPageFill
        load={data}
        height="100%"
        selected
        view={source ? "text" : "html"}
        onRetry={reload}
      />
    </div>
  );
}

export const HTML_PAGE_ENTRY: ArtifactPresentationEntry = {
  ...presentationMetadata("html-page"),
  PaneRenderer: HtmlPagePaneRenderer,
};
