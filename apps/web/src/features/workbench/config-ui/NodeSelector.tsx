"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ArrowLeft, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import { isComposingKeyEvent } from "@/lib/keyboard";
import { FINE_POINTER_QUERY, useMediaQuery } from "@/hooks/use-media-query";
import { tokens } from "@/lib/stylex/tokens.stylex";
import {
  buildCatalogFilters,
  buildSourceFilters,
  catalogNodeKey,
  catalogNodeSpecs,
  filterAndSearchCatalogNodes,
  INPUT_NODES_FILTER,
  nodesCompatibleWithPort,
  groupCatalogNodes,
  visibleCatalogTasks,
  type CatalogFilter,
} from "../authoring/node-catalog";
import {
  INSPECTOR_TITLE_ID,
  NodeInspector,
} from "./node-selector/NodeInspector";
import {
  CompatibilityNote,
  NodeResultList,
  RESULTS_ID,
  resultOptionId,
} from "./node-selector/NodeResultList";
import { NodeSourceBar } from "./node-selector/NodeSourceBar";
import { t } from "@/lib/i18n";

/** Below this the picker shows the list or one node's details, not both. */
const PHONE_LAYOUT_QUERY = "(max-width: 720px)";
/** How far PageUp and PageDown move through the results. */
const PAGE_STEP = 6;

/** A port-scoped Add step invocation using the same routes as canvas wiring. */
export type NodeSelectorCompatibilityContext =
  | {
      direction: "upstream";
      port: Port & { readonly direction: "input" };
    }
  | {
      direction: "downstream";
      port: Port & { readonly direction: "output" };
    };

export interface NodeSelectorProps {
  open: boolean;
  registry: NodeRegistry;
  activeGraphId: string | null;
  /** Limits results to nodes that can connect to the invoking port. */
  compatibility?: NodeSelectorCompatibilityContext;
  /** User-facing reason the registry could not be loaded. */
  errorMessage?: string | null;
  loading?: boolean;
  /** Keeps inspection available while disabling graph mutation for viewers. */
  canInsert?: boolean;
  /** Opens Settings › Tool packs; the shell owns the URL (`?settings=packs`). */
  onManagePacks?: () => void;
  insertDisabledReason?: string;
  /** Controlled-dialog opener, forwarded to Base UI's finalFocus contract. */
  returnFocusRef?: React.RefObject<HTMLElement | null>;
  onOpenChange: (open: boolean) => void;
  onAddNode: (spec: NodeSpec) => void;
  onRetry?: () => void;
}

/**
 * The Add step picker: a command palette over the node catalog. Typing filters
 * and ranks, the arrows move through the results without leaving the search,
 * Enter adds the highlighted node. Beside the list, the highlighted node is
 * shown as it will sit on the canvas, with what it can be wired to.
 */
export function NodeSelector({
  open,
  onOpenChange,
  returnFocusRef,
  ...browser
}: NodeSelectorProps) {
  const finePointer = useMediaQuery(FINE_POINTER_QUERY);
  const dialogRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={dialogRef}
        size="catalog"
        aria-labelledby="node-selector-title"
        aria-describedby="node-selector-description"
        initialFocus={finePointer ? searchRef : dialogRef}
        finalFocus={returnFocusRef}
      >
        {/* Mounted with the dialog, so every opening starts from a clean search. */}
        <NodeBrowser
          {...browser}
          searchRef={searchRef}
          finePointer={finePointer}
        />
      </DialogContent>
    </Dialog>
  );
}

function NodeBrowser({
  registry,
  activeGraphId,
  compatibility,
  errorMessage = null,
  loading = false,
  canInsert = true,
  onManagePacks,
  insertDisabledReason = "You do not have permission to edit this graph.",
  onAddNode,
  onRetry,
  searchRef,
  finePointer,
}: Omit<NodeSelectorProps, "open" | "onOpenChange" | "returnFocusRef"> & {
  searchRef: React.RefObject<HTMLInputElement | null>;
  finePointer: boolean;
}) {
  const phoneLayout = useMediaQuery(PHONE_LAYOUT_QUERY);
  const [query, setQuery] = React.useState("");
  const [activeSourceId, setActiveSourceId] = React.useState<string>("all");
  const [artifactFilterId, setArtifactFilterId] = React.useState<string | null>(
    null,
  );
  const [inputNodesOnly, setInputNodesOnly] = React.useState(false);
  const [activeKey, setActiveKey] = React.useState<string | null>(null);
  const [nodeDetailsOpen, setNodeDetailsOpen] = React.useState(false);
  const [phoneDetailsOpen, setPhoneDetailsOpen] = React.useState(false);
  const options = React.useRef(new Map<string, HTMLElement>());
  const backRef = React.useRef<HTMLButtonElement>(null);
  /** A row to focus once it renders: the phone layout's return to the list. */
  const pendingOptionFocus = React.useRef<string | null>(null);
  const showingDetailsOnly = phoneLayout && phoneDetailsOpen;

  // --- The catalog, narrowed by port, source, refinements and search ---------

  const sourceFilters = React.useMemo(
    () => buildSourceFilters(registry),
    [registry],
  );
  const artifactOptions = React.useMemo(
    () =>
      buildCatalogFilters(registry).filter(
        (filter) => filter.kind === "artifact",
      ),
    [registry],
  );
  const activeSource =
    sourceFilters.find((filter) => filter.id === activeSourceId) ??
    sourceFilters[0];
  const refinements = React.useMemo((): CatalogFilter[] => {
    const artifact = artifactOptions.find(
      (filter) => filter.id === artifactFilterId,
    );
    return [
      ...(artifact ? [artifact] : []),
      ...(inputNodesOnly ? [INPUT_NODES_FILTER] : []),
    ];
  }, [artifactFilterId, artifactOptions, inputNodesOnly]);

  const catalogNodes = React.useMemo(
    () => catalogNodeSpecs(registry, activeGraphId),
    [activeGraphId, registry],
  );
  const reachableNodes = React.useMemo(
    () =>
      compatibility
        ? nodesCompatibleWithPort(catalogNodes, compatibility, registry)
        : catalogNodes,
    [catalogNodes, compatibility, registry],
  );
  const catalogRegistry = React.useMemo(
    () => ({ ...registry, nodes: catalogNodes }),
    [catalogNodes, registry],
  );
  const sourceCounts = React.useMemo(
    () =>
      new Map(
        sourceFilters.map((filter) => [
          filter.id,
          filterAndSearchCatalogNodes(
            reachableNodes,
            [filter, ...refinements],
            "",
            registry,
          ).length,
        ]),
      ),
    [reachableNodes, refinements, registry, sourceFilters],
  );
  const searching = query.trim() !== "";
  const foundNodes = React.useMemo(
    () =>
      loading || errorMessage
        ? []
        : filterAndSearchCatalogNodes(
            reachableNodes,
            [activeSource, ...refinements],
            query,
            registry,
          ),
    [
      activeSource,
      errorMessage,
      loading,
      query,
      reachableNodes,
      refinements,
      registry,
    ],
  );
  const groups = React.useMemo(
    () =>
      groupCatalogNodes(
        foundNodes,
        searching ? [] : visibleCatalogTasks(registry),
      ).map((group) =>
        // The picker says what an engine is for; the canvas's discovery list
        // keeps the short heading.
        group.key.endsWith("-engines")
          ? { ...group, title: t("picker.engines") }
          : group,
      ),
    [foundNodes, registry, searching],
  );
  const orderedNodes = React.useMemo(
    () => groups.flatMap((group) => group.nodes),
    [groups],
  );

  // --- The highlighted node ---------------------------------------------------

  // Nothing is highlighted until the person types or moves: an opened picker
  // never adds a step they did not point at. A search highlights its best match.
  const selectedSpec =
    orderedNodes.find((spec) => catalogNodeKey(spec) === activeKey) ??
    (searching ? orderedNodes[0] : undefined) ??
    null;
  const listedKey = selectedSpec ? catalogNodeKey(selectedSpec) : null;

  // --- Moving, choosing, adding ----------------------------------------------

  const registerOption = React.useCallback(
    (key: string) => (element: HTMLElement | null) => {
      if (element) options.current.set(key, element);
      else options.current.delete(key);
    },
    [],
  );

  React.useEffect(() => {
    if (listedKey === null) return;
    options.current.get(listedKey)?.scrollIntoView?.({ block: "nearest" });
  }, [listedKey]);

  React.useEffect(() => {
    if (showingDetailsOnly) {
      pendingOptionFocus.current = null;
      backRef.current?.focus();
      return;
    }
    const key = pendingOptionFocus.current;
    if (key === null) return;
    pendingOptionFocus.current = null;
    options.current.get(key)?.focus();
  }, [showingDetailsOnly]);

  /** Moves the highlight; `focusRow` also moves focus there (list-focused keys). */
  function moveActive(target: number, focusRow: boolean): void {
    if (!orderedNodes.length) return;
    const index = Math.max(0, Math.min(target, orderedNodes.length - 1));
    const key = catalogNodeKey(orderedNodes[index]!);
    setActiveKey(key);
    if (focusRow) options.current.get(key)?.focus();
  }

  function activeIndex(): number {
    return listedKey === null
      ? -1
      : orderedNodes.findIndex((spec) => catalogNodeKey(spec) === listedKey);
  }

  /** Search and result navigation, including the first Escape to clear a query. */
  function navigate(
    event: React.KeyboardEvent<HTMLElement>,
    focusRow: boolean,
  ) {
    if (isComposingKeyEvent(event.nativeEvent)) {
      event.stopPropagation();
      return;
    }
    if (!focusRow && event.key === "Escape" && query !== "") {
      // The first Escape clears the search; the next closes.
      event.preventDefault();
      event.stopPropagation();
      changeQuery("");
      return;
    }
    const index = activeIndex();
    const moves: Record<string, number> = {
      ArrowDown: index + 1,
      ArrowUp: index - 1,
      PageDown: index + PAGE_STEP,
      PageUp: index - PAGE_STEP,
    };
    if (focusRow) {
      moves.Home = 0;
      moves.End = orderedNodes.length - 1;
    }
    const target = moves[event.key];
    if (target !== undefined) {
      event.preventDefault();
      moveActive(target, focusRow);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (selectedSpec) insertNode(selectedSpec);
    }
  }

  function insertNode(spec: NodeSpec): void {
    if (!canInsert || spec.runnable === false) return;
    onAddNode(spec);
  }

  function changeQuery(next: string): void {
    setQuery(next);
    setActiveKey(null);
  }

  function selectSource(id: string): void {
    setActiveSourceId(id);
    setActiveKey(null);
  }

  function resetSearchAndFilters(): void {
    setQuery("");
    setActiveSourceId("all");
    setArtifactFilterId(null);
    setInputNodesOnly(false);
    setActiveKey(null);
  }

  /** Shows a node from "Works with" in the unfiltered list. */
  function inspectCatalogNode(spec: NodeSpec): void {
    resetSearchAndFilters();
    setActiveKey(catalogNodeKey(spec));
  }

  // --- What the list says -----------------------------------------------------

  const listTitle =
    activeSource.id === "all" ? "All nodes" : `${activeSource.title} nodes`;
  const status = loading
    ? "Loading nodes…"
    : errorMessage
      ? "Nodes could not be loaded."
      : foundNodes.length === 0
        ? "No steps found."
        : `${foundNodes.length} ${foundNodes.length === 1 ? "node" : "nodes"}.`;
  const narrowed =
    searching ||
    activeSource.id !== "all" ||
    artifactFilterId !== null ||
    inputNodesOnly;

  return (
    <>
      <div
        {...stylex.props(s.header, showingDetailsOnly && s.headerPhoneDetails)}
      >
        <div {...stylex.props(s.visuallyHidden)}>
          <DialogTitle id="node-selector-title">
            {t("picker.title")}
          </DialogTitle>
          <DialogDescription
            id="node-selector-description"
            {...stylex.props(s.visuallyHidden)}
          >
            Choose what to add to your workflow.
          </DialogDescription>
        </div>
        <label {...stylex.props(s.search, showingDetailsOnly && s.hidden)}>
          <Search
            size={15}
            aria-hidden="true"
            {...stylex.props(s.searchIcon)}
          />
          <input
            ref={searchRef}
            aria-label={t("picker.search")}
            aria-autocomplete="list"
            aria-controls={RESULTS_ID}
            aria-activedescendant={
              selectedSpec ? resultOptionId(selectedSpec) : undefined
            }
            value={query}
            placeholder={t("picker.search")}
            autoComplete="off"
            spellCheck={false}
            onChange={(event) => changeQuery(event.currentTarget.value)}
            onKeyDown={(event) => navigate(event, false)}
            {...stylex.props(s.searchInput)}
          />
        </label>
      </div>

      {showingDetailsOnly ? null : (
        <>
          <NodeSourceBar
            sources={sourceFilters}
            counts={sourceCounts}
            activeSourceId={activeSource.id}
            onManagePacks={onManagePacks}
            artifactOptions={artifactOptions}
            artifactFilterId={artifactFilterId}
            inputNodesOnly={inputNodesOnly}
            onSelectSource={selectSource}
            onArtifactFilterChange={(id) => {
              setArtifactFilterId(id);
              setActiveKey(null);
            }}
            onInputNodesOnlyChange={(next) => {
              setInputNodesOnly(next);
              setActiveKey(null);
            }}
          />
          {compatibility ? (
            <CompatibilityNote
              direction={compatibility.direction}
              portTitle={compatibility.port.title ?? compatibility.port.name}
            />
          ) : null}
        </>
      )}

      <div {...stylex.props(s.layout, showingDetailsOnly && s.detailsLayout)}>
        <NodeResultList
          label={listTitle}
          status={status}
          errorMessage={errorMessage}
          loading={loading}
          groups={groups}
          activeKey={listedKey}
          hidden={showingDetailsOnly}
          keepSearchFocus={finePointer}
          empty={
            <>
              <span>
                {compatibility
                  ? "No nodes match this port and the current search or filter."
                  : "No steps match this search."}
              </span>
              {narrowed ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={resetSearchAndFilters}
                >
                  Reset search and filter
                </Button>
              ) : null}
            </>
          }
          footer={null}
          registerOption={registerOption}
          onActivate={setActiveKey}
          onChoose={(key) => {
            setActiveKey(key);
            setPhoneDetailsOpen(true);
          }}
          onInsert={insertNode}
          onRetry={onRetry}
          onKeyDown={(event) => {
            if (
              event.target instanceof HTMLElement &&
              event.target.getAttribute("role") === "option"
            ) {
              navigate(event, true);
            }
          }}
        />

        <aside
          aria-label="Node information"
          aria-labelledby={selectedSpec ? INSPECTOR_TITLE_ID : undefined}
          {...stylex.props(
            s.inspector,
            phoneLayout && !phoneDetailsOpen && s.hidden,
          )}
        >
          {selectedSpec ? (
            <NodeInspector
              key={catalogNodeKey(selectedSpec)}
              spec={selectedSpec}
              registry={registry}
              catalogRegistry={catalogRegistry}
              detailsOpen={nodeDetailsOpen}
              canInsert={canInsert}
              insertDisabledReason={insertDisabledReason}
              showEnterHint={finePointer}
              leading={
                showingDetailsOnly ? (
                  <Button
                    ref={backRef}
                    variant="ghost"
                    size="lg"
                    xstyle={s.backPlacement}
                    onClick={() => {
                      pendingOptionFocus.current = listedKey;
                      setPhoneDetailsOpen(false);
                    }}
                  >
                    <ArrowLeft size={16} aria-hidden="true" /> Back to results
                  </Button>
                ) : null
              }
              onDetailsOpenChange={setNodeDetailsOpen}
              onInspect={inspectCatalogNode}
              onInsert={() => insertNode(selectedSpec)}
            />
          ) : (
            <div {...stylex.props(s.empty)}>
              {loading
                ? "Loading node details…"
                : errorMessage
                  ? "Node details are unavailable until the list loads."
                  : "Select a step to see what it needs and what it produces."}
            </div>
          )}
        </aside>
      </div>
    </>
  );
}

const s = stylex.create({
  /** The search is the header; the dialog's close button sits at its end. */
  header: {
    flexShrink: 0,
    padding: {
      default: "12px 56px 10px 12px",
      "@media (max-width: 720px)": "12px 60px 10px 12px",
    },
  },
  headerPhoneDetails: { display: "none" },
  search: {
    position: "relative",
    minWidth: 0,
    height: { default: "42px", "@media (pointer: coarse)": "46px" },
    display: "flex",
    alignItems: "center",
    gap: "10px",
    paddingInline: "13px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorBorder,
      ":focus-within": tokens.colorBorderStrong,
    },
    borderRadius: "10px",
    backgroundColor: {
      default: tokens.colorSurfaceSunken,
      ":focus-within": tokens.colorBg,
    },
    color: tokens.colorSubtle,
    cursor: "text",
    transitionProperty: "border-color, background-color",
    transitionDuration: "120ms",
  },
  searchIcon: { flexShrink: 0 },
  searchInput: {
    minWidth: 0,
    flex: 1,
    height: "100%",
    padding: 0,
    borderWidth: 0,
    backgroundColor: "transparent",
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: "14px",
    outline: "none",
    "::placeholder": { color: tokens.colorSubtle },
  },
  hidden: { display: "none" },
  layout: {
    minHeight: 0,
    flex: 1,
    display: "grid",
    overflow: "hidden",
    overscrollBehaviorY: "contain",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
    paddingBottom: {
      default: 0,
      "@media (max-width: 720px)": "env(safe-area-inset-bottom, 0px)",
    },
    gridTemplateColumns: {
      default: "minmax(0, 1fr) 380px",
      "@media (max-width: 1024px)": "minmax(0, 1fr) minmax(0, 1fr)",
      "@media (max-width: 720px)": "1fr",
    },
    gridTemplateRows: "minmax(0, 1fr)",
    gridTemplateAreas: {
      default: '"nodes inspector"',
      "@media (max-width: 720px)": '"nodes"',
    },
  },
  detailsLayout: {
    borderTopWidth: 0,
    gridTemplateColumns: "minmax(0, 1fr)",
    gridTemplateAreas: '"inspector"',
  },
  inspector: {
    gridArea: "inspector",
    minWidth: 0,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    borderLeftWidth: { default: 1, "@media (max-width: 720px)": 0 },
    borderLeftStyle: "solid",
    borderLeftColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  backPlacement: {
    alignSelf: "flex-start",
    height: "40px",
    margin: "8px 8px 0",
    paddingInline: "10px 14px",
  },

  empty: {
    minHeight: "160px",
    display: "grid",
    placeItems: "center",
    padding: "24px",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeSm,
    textAlign: "center",
  },
  visuallyHidden: {
    position: "absolute",
    width: "1px",
    height: "1px",
    padding: 0,
    margin: "-1px",
    overflow: "hidden",
    clip: "rect(0, 0, 0, 0)",
    whiteSpace: "nowrap",
    borderWidth: 0,
  },
});
