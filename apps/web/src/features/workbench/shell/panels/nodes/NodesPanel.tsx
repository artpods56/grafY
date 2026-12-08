"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, ChevronRight, Plus, Search } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ProviderIcon } from "@/features/credentials/ProviderIcon";
import type { NodeRegistry, NodeSpec, Port } from "@/lib/api";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  formatArtifactTypeLabel,
  formatArtifactTypeSequence,
} from "../../../artifacts/artifact-type-label";
import {
  catalogNodeKey,
  catalogNodeSpecs,
} from "../../../authoring/node-catalog";
import { writeAssemblyDrag, writeNodeDrag } from "../../../authoring/node-drag";
import { taskAssembly } from "../../../authoring/task-assembly";
import { artifactTypeColor } from "../../../config-ui/nodes.css";
import { PanelFooter } from "../flow/PanelFooter";
import { PanelHeader, PanelHeaderTitle } from "../panel-header";
import type { PanelContext } from "../panel-module";
import { PanelMessage } from "../PanelMessage";
import { providerIconForEngine } from "../steps/StepRow";

import { enginesFor, nodesPanelModel, rowPorts } from "./nodes-panel-model";
import { TaskCluster } from "./TaskCluster";

/** How many port marks a row draws on each side before it stops counting. */
const MARKS_PER_SIDE = 3;

const s = stylex.create({
  root: {
    flex: 1,
    minHeight: 0,
    display: "flex",
    flexDirection: "column",
    color: tokens.colorText,
  },
  findRow: {
    flexShrink: 0,
    paddingBlock: tokens.space2,
    paddingInline: tokens.space3,
  },
  search: {
    height: "28px",
    display: "flex",
    alignItems: "center",
    gap: "6px",
    paddingInline: "8px",
    borderWidth: 1,
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorDivider,
      ":focus-within": tokens.colorAccentBorder,
    },
    borderRadius: tokens.radiusSm,
    color: tokens.colorMuted,
  },
  searchInput: {
    minWidth: 0,
    flex: 1,
    height: "100%",
    borderWidth: 0,
    padding: 0,
    backgroundColor: "transparent",
    color: tokens.colorText,
    font: "inherit",
    fontSize: tokens.fontSizeSm,
    outline: "none",
    "::placeholder": { color: tokens.colorSubtle },
  },
  list: {
    flex: 1,
    minHeight: 0,
    overflowY: "auto",
    scrollbarWidth: "none",
    paddingBottom: tokens.space4,
  },
  area: {
    margin: 0,
    paddingTop: tokens.space4,
    paddingBottom: tokens.space1,
    paddingInline: tokens.space3,
    fontSize: "10px",
    fontWeight: 600,
    letterSpacing: "0.06em",
    textTransform: "uppercase",
    color: tokens.colorSubtle,
  },
  task: {
    width: "100%",
    display: "grid",
    gridTemplateColumns: "14px minmax(0, 1fr) auto",
    alignItems: "baseline",
    columnGap: "6px",
    rowGap: "1px",
    paddingBlock: "6px",
    paddingInline: tokens.space2,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorTextEmphasis,
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  chevron: {
    alignSelf: "center",
    color: tokens.colorSubtle,
  },
  taskTitle: {
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
  },
  taskCount: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
    fontVariantNumeric: "tabular-nums",
  },
  taskDescription: {
    gridColumn: "2 / -1",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  rows: {
    display: "grid",
    paddingInline: tokens.space1,
    paddingBottom: tokens.space1,
  },
  row: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "baseline",
    columnGap: tokens.space2,
    paddingBlock: "6px",
    paddingInlineStart: "26px",
    paddingInlineEnd: tokens.space2,
    borderRadius: tokens.radiusSm,
    borderWidth: 0,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorText,
    font: "inherit",
    textAlign: "start",
    cursor: "pointer",
  },
  rowOpen: {
    backgroundColor: {
      default: tokens.colorHover,
      ":hover": tokens.colorHover,
    },
  },
  rowTitle: {
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    color: tokens.colorTextEmphasis,
  },
  rowDescription: {
    gridColumn: "1 / -1",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
  },
  flow: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
  },
  arrow: {
    width: "10px",
    height: "1px",
    backgroundColor: tokens.colorBorderStrong,
  },
  mark: {
    flexShrink: 0,
    boxSizing: "border-box",
    width: "9px",
    height: "9px",
    borderRadius: "50%",
    borderWidth: 2,
    borderStyle: "solid",
  },
  /** A list port: the second ring, as on a card (single ring = T). */
  markMany: {
    marginInline: "2px",
    boxShadow: `0 0 0 1.5px ${tokens.colorSurface}, 0 0 0 3px currentColor`,
  },
  details: {
    display: "grid",
    gridTemplateColumns: "auto minmax(0, 1fr)",
    alignItems: "center",
    columnGap: tokens.space3,
    rowGap: "6px",
    marginInlineStart: "26px",
    marginInlineEnd: tokens.space2,
    paddingBlock: tokens.space2,
    fontSize: tokens.fontSizeXs,
  },
  detailKey: { color: tokens.colorSubtle },
  detailValue: {
    minWidth: 0,
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    columnGap: tokens.space3,
    rowGap: "4px",
    color: tokens.colorText,
  },
  port: { display: "inline-flex", alignItems: "center", gap: "6px" },
  actions: {
    gridColumn: "1 / -1",
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingTop: "4px",
  },
  hint: { color: tokens.colorSubtle },
  engines: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(88px, 1fr))",
    gap: "2px",
    paddingInlineStart: "22px",
    paddingInlineEnd: tokens.space2,
    paddingBottom: tokens.space2,
  },
  engine: {
    display: "grid",
    justifyItems: "center",
    gap: "6px",
    paddingBlock: tokens.space2,
    paddingInline: "4px",
    borderWidth: 0,
    borderRadius: tokens.radiusSm,
    backgroundColor: {
      default: "transparent",
      ":hover": tokens.colorHover,
    },
    color: tokens.colorText,
    font: "inherit",
    fontSize: tokens.fontSizeXs,
    textAlign: "center",
    cursor: "pointer",
  },
  placeAll: {
    display: "flex",
    alignItems: "center",
    gap: tokens.space2,
    paddingInlineStart: "26px",
    paddingBottom: tokens.space2,
    fontSize: tokens.fontSizeXs,
  },
  enginesLabel: {
    margin: 0,
    paddingTop: "4px",
    paddingInlineStart: "26px",
    fontSize: tokens.fontSizeXs,
    color: tokens.colorSubtle,
  },
});

function PortMark({ port }: { port: Port }) {
  const color = port.artifact_type
    ? artifactTypeColor(port.artifact_type.id, tokens.colorMuted)
    : tokens.colorMuted;
  return (
    <span
      aria-hidden="true"
      style={{ color, borderColor: color }}
      {...stylex.props(s.mark, port.shape === "many" ? s.markMany : null)}
    />
  );
}

function portText(port: Port, registry: NodeRegistry): string {
  const name = port.title ?? port.name;
  if (!port.artifact_type) return name;
  const type = formatArtifactTypeLabel(
    port.artifact_type,
    registry.artifact_types,
  );
  const shownType =
    port.shape === "many" ? formatArtifactTypeSequence(type) : type;
  // A port often carries its type's own title; "Boxes on the page: Boxes on the page" says nothing twice.
  if (shownType.toLowerCase() === name.toLowerCase()) return name;
  return `${name}: ${shownType}`;
}

function PortFlow({ spec }: { spec: NodeSpec }) {
  const { inputs, outputs } = rowPorts(spec);
  return (
    <span aria-hidden="true" {...stylex.props(s.flow)}>
      {inputs.slice(0, MARKS_PER_SIDE).map((port) => (
        <PortMark key={`in-${port.name}`} port={port} />
      ))}
      <span {...stylex.props(s.arrow)} />
      {outputs.slice(0, MARKS_PER_SIDE).map((port) => (
        <PortMark key={`out-${port.name}`} port={port} />
      ))}
    </span>
  );
}

function NodeRow({
  spec,
  open,
  onToggle,
  context,
}: {
  spec: NodeSpec;
  open: boolean;
  onToggle: () => void;
  context: PanelContext;
}) {
  const registry = context.registry!;
  const nodes = context.nodes;
  const canInsert = nodes?.canInsert ?? false;
  const { inputs, outputs } = rowPorts(spec);
  const engines = open ? enginesFor(spec, registry) : [];
  const detailsId = `nodes-panel-${catalogNodeKey(spec)}`;
  return (
    <>
      <button
        type="button"
        draggable={canInsert}
        aria-expanded={open}
        aria-controls={open ? detailsId : undefined}
        data-node-key={catalogNodeKey(spec)}
        onClick={onToggle}
        onDragStart={(event) => writeNodeDrag(event.dataTransfer, spec)}
        {...stylex.props(s.row, open ? s.rowOpen : null)}
      >
        <span {...stylex.props(s.rowTitle)}>{spec.title}</span>
        <PortFlow spec={spec} />
        {spec.description ? (
          <span {...stylex.props(s.rowDescription)}>{spec.description}</span>
        ) : null}
      </button>
      {open ? (
        <div id={detailsId} {...stylex.props(s.details)}>
          {inputs.length ? (
            <>
              <span {...stylex.props(s.detailKey)}>{t("nodes.takes")}</span>
              <span {...stylex.props(s.detailValue)}>
                {inputs.map((port) => (
                  <span key={port.name} {...stylex.props(s.port)}>
                    <PortMark port={port} />
                    {portText(port, registry)}
                  </span>
                ))}
              </span>
            </>
          ) : null}
          {outputs.length ? (
            <>
              <span {...stylex.props(s.detailKey)}>{t("nodes.gives")}</span>
              <span {...stylex.props(s.detailValue)}>
                {outputs.map((port) => (
                  <span key={port.name} {...stylex.props(s.port)}>
                    <PortMark port={port} />
                    {portText(port, registry)}
                  </span>
                ))}
              </span>
            </>
          ) : null}
          {engines.length ? (
            <>
              <span {...stylex.props(s.detailKey)}>{t("nodes.runsOn")}</span>
              <span {...stylex.props(s.detailValue)}>
                {engines.map((engine) => (
                  <span key={catalogNodeKey(engine)} {...stylex.props(s.port)}>
                    <ProviderIcon
                      name={providerIconForEngine({ title: engine.title })}
                      size="sm"
                    />
                    {engine.title}
                  </span>
                ))}
              </span>
            </>
          ) : null}
          <div {...stylex.props(s.actions)}>
            <Button
              size="sm"
              disabled={!canInsert}
              title={canInsert ? undefined : nodes?.insertDisabledReason}
              onClick={() => nodes?.onAddNode(spec)}
            >
              <Plus size={12} aria-hidden="true" />
              {t("nodes.add")}
            </Button>
            {canInsert ? (
              <span {...stylex.props(s.hint)}>{t("nodes.dragHint")}</span>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}

/**
 * The Nodes tab: what this Workspace can do, by area and Task. A row opens in
 * place to say what the node takes and gives and what it runs on; Add places
 * it where the canvas places new nodes, and a drag places it under the pointer.
 */
export function NodesPanel(context: PanelContext) {
  const { registry, nodes } = context;
  const [query, setQuery] = React.useState("");
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  const [unfolded, setUnfolded] = React.useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // The engine picked per service slot in a cluster, by slot key.
  const [engines, setEngines] = React.useState<Record<string, string>>({});
  const model = React.useMemo(
    () => (registry ? nodesPanelModel(registry, query) : null),
    [registry, query],
  );
  const catalogNodes = React.useMemo(
    () => (registry ? catalogNodeSpecs(registry) : []),
    [registry],
  );

  if (!registry || !model) {
    return <PanelMessage>{t("nodes.loading")}</PanelMessage>;
  }
  const searching = query.trim() !== "";
  const toggleTask = (slug: string) =>
    setUnfolded((current) => {
      const next = new Set(current);
      if (next.has(slug)) next.delete(slug);
      else next.add(slug);
      return next;
    });

  return (
    <div {...stylex.props(s.root)} data-nodes-panel="">
      <PanelHeader>
        <PanelHeaderTitle>
          {searching
            ? t("nodes.summaryFiltered", {
                shown: model.shown,
                total: model.total,
              })
            : t("nodes.summary", { count: model.total })}
        </PanelHeaderTitle>
      </PanelHeader>
      <div {...stylex.props(s.findRow)}>
        <label {...stylex.props(s.search)}>
          <Search size={12} aria-hidden="true" />
          <input
            type="search"
            value={query}
            placeholder={t("nodes.search.placeholder")}
            aria-label={t("nodes.search.field")}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Escape" && query !== "") {
                event.preventDefault();
                event.stopPropagation();
                setQuery("");
              }
            }}
            {...stylex.props(s.searchInput)}
          />
        </label>
      </div>
      <div {...stylex.props(s.list)}>
        {model.areas.length === 0 ? (
          <PanelMessage>
            {searching
              ? t("nodes.noMatch", { query: query.trim() })
              : t("nodes.empty")}
          </PanelMessage>
        ) : null}
        {model.areas.map(({ area, tasks }) => (
          <section key={area.slug} aria-label={area.title}>
            <h3 {...stylex.props(s.area)}>{area.title}</h3>
            {tasks.map((group) => {
              const slug = group.task.slug;
              // Tasks start folded; a search shows every Task it found.
              const expanded = searching || unfolded.has(slug);
              const count = group.operators.length + group.engines.length;
              // Searching lists what matched; browsing shows the Task built.
              const assembly =
                expanded && !searching
                  ? taskAssembly(group.task, catalogNodes, engines)
                  : null;
              return (
                <div key={slug} data-task={slug}>
                  <button
                    type="button"
                    aria-expanded={expanded}
                    onClick={() => toggleTask(slug)}
                    {...stylex.props(s.task)}
                  >
                    {expanded ? (
                      <ChevronDown size={12} {...stylex.props(s.chevron)} />
                    ) : (
                      <ChevronRight size={12} {...stylex.props(s.chevron)} />
                    )}
                    <span {...stylex.props(s.taskTitle)}>
                      {group.task.title}
                    </span>
                    <span {...stylex.props(s.taskCount)}>{count}</span>
                    {expanded ? (
                      <span {...stylex.props(s.taskDescription)}>
                        {group.task.description}
                      </span>
                    ) : null}
                  </button>
                  {assembly ? (
                    <>
                      <TaskCluster
                        assembly={assembly}
                        canInsert={nodes?.canInsert ?? false}
                        onSwapEngine={(slot, engine) =>
                          setEngines((current) => ({
                            ...current,
                            [slot]: engine.operator_id,
                          }))
                        }
                      />
                      <div {...stylex.props(s.placeAll)}>
                        <Button
                          size="sm"
                          draggable={nodes?.canInsert ?? false}
                          disabled={!nodes?.canInsert || !nodes.onPlaceAssembly}
                          title={
                            nodes?.canInsert
                              ? undefined
                              : nodes?.insertDisabledReason
                          }
                          onClick={() => nodes?.onPlaceAssembly?.(assembly)}
                          onDragStart={(event) =>
                            writeAssemblyDrag(event.dataTransfer, {
                              task: slug,
                              engines,
                            })
                          }
                        >
                          <Plus size={12} aria-hidden="true" />
                          {t("nodes.placeAll", {
                            count: assembly.parts.filter((part) => part.spec)
                              .length,
                          })}
                        </Button>
                        {nodes?.canInsert ? (
                          <span {...stylex.props(s.hint)}>
                            {t("nodes.placeAllHint")}
                          </span>
                        ) : null}
                      </div>
                      {assembly.others.length ? (
                        <>
                          <p {...stylex.props(s.enginesLabel)}>
                            {t("nodes.also")}
                          </p>
                          <div {...stylex.props(s.rows)}>
                            {assembly.others.map((spec) => {
                              const key = `${slug}:${catalogNodeKey(spec)}`;
                              return (
                                <NodeRow
                                  key={key}
                                  spec={spec}
                                  open={openKey === key}
                                  onToggle={() =>
                                    setOpenKey((current) =>
                                      current === key ? null : key,
                                    )
                                  }
                                  context={context}
                                />
                              );
                            })}
                          </div>
                        </>
                      ) : null}
                    </>
                  ) : expanded ? (
                    <>
                      <div {...stylex.props(s.rows)}>
                        {group.operators.map((spec) => {
                          const key = `${slug}:${catalogNodeKey(spec)}`;
                          return (
                            <NodeRow
                              key={key}
                              spec={spec}
                              open={openKey === key}
                              onToggle={() =>
                                setOpenKey((current) =>
                                  current === key ? null : key,
                                )
                              }
                              context={context}
                            />
                          );
                        })}
                      </div>
                      {group.engines.length ? (
                        <>
                          <p {...stylex.props(s.enginesLabel)}>
                            {t("nodes.engines")}
                          </p>
                          <div {...stylex.props(s.engines)}>
                            {group.engines.map((engine) => (
                              <button
                                key={catalogNodeKey(engine)}
                                type="button"
                                draggable={nodes?.canInsert ?? false}
                                disabled={!nodes?.canInsert}
                                title={engine.description || engine.title}
                                aria-label={engine.title}
                                data-node-key={catalogNodeKey(engine)}
                                onClick={() => nodes?.onAddNode(engine)}
                                onDragStart={(event) =>
                                  writeNodeDrag(event.dataTransfer, engine)
                                }
                                {...stylex.props(s.engine)}
                              >
                                <ProviderIcon
                                  name={providerIconForEngine({
                                    title: engine.title,
                                  })}
                                  size="lg"
                                />
                                {engine.title}
                              </button>
                            ))}
                          </div>
                        </>
                      ) : null}
                    </>
                  ) : null}
                </div>
              );
            })}
          </section>
        ))}
      </div>
      {nodes?.onManagePacks ? (
        <PanelFooter
          left={t("nodes.footer")}
          right={
            <Button size="sm" variant="ghost" onClick={nodes.onManagePacks}>
              {t("picker.managePacks")}
            </Button>
          }
        />
      ) : null}
    </div>
  );
}
