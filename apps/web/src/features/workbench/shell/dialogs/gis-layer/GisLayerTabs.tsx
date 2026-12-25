"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  Braces,
  Database,
  Download,
  Globe,
  Image as ImageIcon,
} from "lucide-react";

import { COMPACT_QUERY } from "@/lib/breakpoints";
import { t } from "@/lib/i18n";
import { useMediaQuery } from "@/hooks/use-media-query";

import type { GisLayerTab } from "./gis-layer-reducer";
import { gisLayerStyles as s } from "./gis-layer.styles";

export const GIS_LAYER_TAB_ORDER: readonly GisLayerTab[] = [
  "geojson",
  "gpkg",
  "raster",
  "wms",
  "wfs",
] as const;

const TAB_ORDER = GIS_LAYER_TAB_ORDER;

const TAB_ICONS: Record<GisLayerTab, React.ReactNode> = {
  geojson: <Braces size={15} aria-hidden="true" />,
  gpkg: <Database size={15} aria-hidden="true" />,
  raster: <ImageIcon size={15} aria-hidden="true" />,
  wms: <Globe size={15} aria-hidden="true" />,
  wfs: <Download size={15} aria-hidden="true" />,
};

const TAB_LABEL_KEYS: Record<GisLayerTab, Parameters<typeof t>[0]> = {
  geojson: "canvas.gisLayer.tab.geojson",
  gpkg: "canvas.gisLayer.tab.gpkg",
  raster: "canvas.gisLayer.tab.raster",
  wms: "canvas.gisLayer.tab.wms",
  wfs: "canvas.gisLayer.tab.wfs",
};

export interface GisLayerTabsProps {
  readonly tab: GisLayerTab;
  readonly onTabChange: (tab: GisLayerTab) => void;
  /** Prefix for the tab and panel ids that `aria-controls`/`aria-labelledby` pair. */
  readonly idPrefix: string;
}

export function gisLayerTabId(idPrefix: string, tab: GisLayerTab): string {
  return `${idPrefix}-tab-${tab}`;
}

export function gisLayerPanelId(idPrefix: string, tab: GisLayerTab): string {
  return `${idPrefix}-panel-${tab}`;
}

/**
 * The layer-type tab rail (§3.2). A vertical `role="tablist"` on desktop and a
 * horizontal one under `COMPACT_QUERY`; arrow keys follow the orientation,
 * Home and End jump to the ends, and `tabIndex` roves so the tab list is one
 * stop in the tab order. Icon plus text, never a pill.
 */
export function GisLayerTabs({
  tab,
  onTabChange,
  idPrefix,
}: GisLayerTabsProps) {
  const compact = useMediaQuery(COMPACT_QUERY);
  const orientation = compact ? "horizontal" : "vertical";
  const tabRefs = React.useRef(new Map<GisLayerTab, HTMLButtonElement>());

  const focusTab = (next: GisLayerTab) => {
    onTabChange(next);
    tabRefs.current.get(next)?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const currentIndex = TAB_ORDER.indexOf(tab);
    let nextIndex: number | null = null;
    switch (event.key) {
      case "ArrowUp":
        if (orientation === "vertical") {
          nextIndex =
            currentIndex <= 0 ? TAB_ORDER.length - 1 : currentIndex - 1;
        }
        break;
      case "ArrowDown":
        if (orientation === "vertical") {
          nextIndex =
            currentIndex >= TAB_ORDER.length - 1 ? 0 : currentIndex + 1;
        }
        break;
      case "ArrowLeft":
        if (orientation === "horizontal") {
          nextIndex =
            currentIndex <= 0 ? TAB_ORDER.length - 1 : currentIndex - 1;
        }
        break;
      case "ArrowRight":
        if (orientation === "horizontal") {
          nextIndex =
            currentIndex >= TAB_ORDER.length - 1 ? 0 : currentIndex + 1;
        }
        break;
      case "Home":
        nextIndex = 0;
        break;
      case "End":
        nextIndex = TAB_ORDER.length - 1;
        break;
      default:
        return;
    }
    if (nextIndex === null) return;
    event.preventDefault();
    event.stopPropagation();
    const next = TAB_ORDER[nextIndex];
    if (next) focusTab(next);
  };

  return (
    <div
      role="tablist"
      aria-orientation={orientation}
      aria-label={t("canvas.gisLayer.tabs")}
      onKeyDown={onKeyDown}
      {...stylex.props(s.rail)}
      data-gis-layer-tabs=""
    >
      {TAB_ORDER.map((candidate) => {
        const selected = candidate === tab;
        return (
          <button
            key={candidate}
            ref={(node) => {
              if (node) tabRefs.current.set(candidate, node);
              else tabRefs.current.delete(candidate);
            }}
            type="button"
            role="tab"
            id={gisLayerTabId(idPrefix, candidate)}
            aria-selected={selected}
            aria-controls={gisLayerPanelId(idPrefix, candidate)}
            tabIndex={selected ? 0 : -1}
            onClick={() => onTabChange(candidate)}
            {...stylex.props(s.tab)}
          >
            <span {...stylex.props(s.tabIcon)}>{TAB_ICONS[candidate]}</span>
            {t(TAB_LABEL_KEYS[candidate])}
          </button>
        );
      })}
    </div>
  );
}
