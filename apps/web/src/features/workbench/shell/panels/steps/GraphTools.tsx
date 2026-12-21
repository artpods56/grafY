"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Frame, ListFilter, Play } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { TextInput } from "@/components/ui/field";
import {
  Menu,
  MenuContent,
  MenuRadioGroup,
  MenuRadioItem,
  MenuTrigger,
} from "@/components/ui/menu";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { phoneTouch } from "@/components/ui/touch-target";
import { useMediaQuery } from "@/hooks/use-media-query";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import { PanelHeader } from "../panel-header";

import type { GraphLayout } from "./graph-outline";
import type { StepsFilter, StepsModel } from "./steps-model";

const LAYOUT_KEY = "grafy-graph-layout";

function readLayout(): GraphLayout {
  try {
    const value = window.localStorage.getItem(LAYOUT_KEY);
    if (value === "navigator" || value === "visual") return value;
  } catch {
    // The preference is optional in private windows.
  }
  return "minimal";
}

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  return () => window.removeEventListener("storage", listener);
}

/** Only the layout travels between projects, never a graph id or selection. */
export function useStoredGraphLayout(): GraphLayout {
  return React.useSyncExternalStore(subscribe, readLayout, () => "minimal");
}

const s = stylex.create({
  layouts: {
    flex: 1,
    minWidth: 0,
    gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1.3fr) minmax(0, 1fr)",
  },
  accessible: {
    position: "absolute",
    width: 1,
    height: 1,
    overflow: "hidden",
    clipPath: "inset(50%)",
  },
  tools: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space1,
    paddingInline: tokens.space3,
    paddingBlock: tokens.space2,
  },
  headerTools: { flex: 1, minWidth: 0, paddingBlock: 0, paddingInline: 0 },
  search: {
    flex: 1,
    minWidth: 0,
    backgroundColor: tokens.colorSurfaceSunken,
  },
  name: {
    alignSelf: "flex-start",
    marginInline: tokens.space2,
    marginBottom: tokens.space1,
  },
  actionBar: {
    display: "flex",
    alignItems: "center",
    flexWrap: "wrap",
    gap: tokens.space1,
    paddingInline: tokens.space2,
    marginBottom: tokens.space1,
  },
});

function layoutLabel(name: string, short: string) {
  return (
    <span title={name}>
      <span aria-hidden="true">{short}</span>
      <span {...stylex.props(s.accessible)}>{name}</span>
    </span>
  );
}

export function GraphTools({
  layout,
  onLayout,
  filter,
  onFilter,
  query,
  onQuery,
  model,
  onNameSelection,
  onRunOutOfDate,
  canRunAll = false,
}: {
  readonly layout: GraphLayout;
  readonly onLayout: (layout: GraphLayout) => void;
  readonly filter: StepsFilter;
  readonly onFilter: (filter: StepsFilter) => void;
  readonly query: string;
  readonly onQuery: (query: string) => void;
  readonly model: StepsModel;
  readonly onNameSelection?: () => void;
  readonly onRunOutOfDate?: () => void;
  readonly canRunAll?: boolean;
}) {
  const options = [
    { value: "all", label: t("steps.filter.all"), count: model.counts.steps },
    {
      value: "attention",
      label: t("steps.filter.attention"),
      count: model.rows.filter((row) => row.attention).length,
    },
    {
      value: "outOfDate",
      label: t("steps.filter.outOfDate"),
      count: model.counts.outOfDate,
    },
  ] as const;
  const current =
    options.find((option) => option.value === filter) ?? options[0];
  // On a landscape phone the half sheet can only fit two rows below
  // its header. Keep them available to the graph index.
  const inHeader = useMediaQuery("(min-width: 560px) and (max-height: 500px)");
  const tools = (
    <div {...stylex.props(s.tools, inHeader && s.headerTools)}>
      <TextInput
        type="search"
        aria-label={t("steps.graph.search")}
        placeholder={t("steps.graph.search")}
        xstyle={[s.search, phoneTouch.on]}
        value={query}
        onChange={(event) => onQuery(event.currentTarget.value)}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape") onQuery("");
        }}
      />
      {model.attention.length || model.counts.outOfDate || filter !== "all" ? (
        <Menu>
          <MenuTrigger
            render={
              filter === "all" ? (
                <IconButton
                  size="sm"
                  label={t("steps.graph.filter")}
                  xstyle={phoneTouch.square}
                />
              ) : (
                <Button
                  variant="ghost"
                  size="xs"
                  aria-label={`${t("steps.graph.filter")} · ${current.label}`}
                  xstyle={phoneTouch.on}
                />
              )
            }
          >
            <ListFilter size={15} aria-hidden="true" />
            {filter === "all" ? null : current.label}
          </MenuTrigger>
          <MenuContent align="end">
            <MenuRadioGroup
              value={filter}
              onValueChange={(next: unknown) => {
                const option = options.find((item) => item.value === next);
                if (option) onFilter(option.value);
              }}
            >
              {options.map((option) => (
                <MenuRadioItem
                  key={option.value}
                  value={option.value}
                  hint={String(option.count)}
                  disabled={!option.count && option.value !== "all"}
                  closeOnClick
                >
                  {option.label}
                </MenuRadioItem>
              ))}
            </MenuRadioGroup>
          </MenuContent>
        </Menu>
      ) : null}
    </div>
  );
  const runnableCount = model.counts.outOfDate + model.counts.failed;
  return (
    <>
      <PanelHeader>
        <SegmentedControl<GraphLayout>
          aria-label={t("steps.graph.layout")}
          size="sm"
          xstyle={s.layouts}
          segmentXstyle={phoneTouch.on}
          value={layout}
          options={[
            {
              value: "minimal",
              label: layoutLabel(
                t("steps.graph.minimal"),
                t("steps.graph.labelMinimal"),
              ),
            },
            {
              value: "navigator",
              label: layoutLabel(
                t("steps.graph.navigator"),
                t("steps.graph.labelNavigator"),
              ),
            },
            {
              value: "visual",
              label: layoutLabel(
                t("steps.graph.visual"),
                t("steps.graph.labelVisual"),
              ),
            },
          ]}
          onValueChange={(next) => {
            onLayout(next);
            try {
              window.localStorage.setItem(LAYOUT_KEY, next);
            } catch {
              // The in-panel choice still applies while storage is unavailable.
            }
          }}
        />
        {inHeader && tools}
      </PanelHeader>
      {!inHeader && tools}
      {onNameSelection || (runnableCount > 0 && onRunOutOfDate) ? (
        <div {...stylex.props(s.actionBar)}>
          {runnableCount > 0 && onRunOutOfDate ? (
            <Button
              variant="secondary"
              size="xs"
              data-run-stale=""
              title={t("steps.graph.runStaleTitle")}
              disabled={!canRunAll}
              xstyle={phoneTouch.on}
              onClick={onRunOutOfDate}
            >
              <Play size={11} aria-hidden="true" />
              {t("steps.graph.runStale", { count: runnableCount })}
            </Button>
          ) : null}
          {onNameSelection ? (
            <Button
              variant="ghost"
              size="sm"
              xstyle={phoneTouch.on}
              onClick={onNameSelection}
            >
              <Frame size={14} aria-hidden="true" />
              {t("steps.graph.nameSelection")}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
