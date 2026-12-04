"use client";

import * as React from "react";

import {
  SegmentedControl,
  type SegmentedOption,
} from "@/components/ui/segmented-control";
import { t, type MessageKey } from "@/lib/i18n";

import { GRAPH_BROWSER_VIEWS, type GraphBrowserView } from "./browser-filters";

/** One label per view the address contract allows: a missing one is a type error. */
const VIEW_LABELS: Record<GraphBrowserView, MessageKey> = {
  recent: "projects.view.recent",
  starred: "projects.view.starred",
  all: "projects.view.all",
  archived: "projects.view.archived",
};

export type GraphViewToggleProps = {
  value: GraphBrowserView;
  onValueChange: (value: GraphBrowserView) => void;
};

/** The Projects page tabs: Recent | Starred | All | Archived (W3). */
export function GraphViewToggle({
  value,
  onValueChange,
}: GraphViewToggleProps) {
  const options: readonly SegmentedOption<GraphBrowserView>[] =
    GRAPH_BROWSER_VIEWS.map((view) => ({
      value: view,
      label: t(VIEW_LABELS[view]),
    }));
  return (
    <SegmentedControl
      aria-label={t("projects.views")}
      value={value}
      options={options}
      onValueChange={onValueChange}
    />
  );
}
