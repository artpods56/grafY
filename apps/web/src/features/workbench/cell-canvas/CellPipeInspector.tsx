"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { Eye, X } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Surface } from "@/components/ui/surface";
import { Switch } from "@/components/ui/switch";
import type { EdgeCollectionMode } from "@/lib/api";
import { t } from "@/lib/i18n";
import { overlay } from "@/lib/stylex/overlay.stylex";
import { tokens } from "@/lib/stylex/tokens.stylex";

import type { ArtifactOriginEdge } from "../artifacts/artifact-origin-edge";
import type {
  ArtifactCardEdge,
  ArtifactCardEdgeUpdate,
} from "../artifacts/card-presentation";
import type { WorkflowEdge, WorkflowEdgeUpdate } from "../authoring/types";
import { useCellViewportApi } from "./CellCanvasContext";
import type { CellPipeModel, WorldPoint } from "./cell-model";
import type { OriginRoleInGraph } from "./cell-pipe-adapter";
import {
  conversionPathsEqual,
  feedChoicesFromRouteOptions,
  projectionsEqual,
} from "../authoring/connection-feeds";

const POPOVER_WIDTH = 264;
const VIEWPORT_MARGIN = 12;
const VERTICAL_OFFSET = 16;
const ESTIMATED_HEIGHT = 240;

const s = stylex.create({
  wrapper: {
    position: "fixed",
    // Keep in sync with POPOVER_WIDTH.
    width: "264px",
    zIndex: 60,
    pointerEvents: "auto",
  },
  surface: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "10px",
    overflowY: "auto",
    maxHeight: "inherit",
  },
  sources: {
    fontSize: tokens.fontSizeXs,
    overflowWrap: "anywhere",
    overflowY: "auto",
    maxHeight: "120px",
    flexShrink: 0,
    paddingInlineStart: "18px",
  },
  header: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "8px",
  },
  headerTitles: {
    minWidth: 0,
    display: "flex",
    flexDirection: "column",
    gap: "2px",
  },
  title: {
    fontSize: tokens.fontSizeSm,
    fontWeight: 600,
    color: tokens.colorTextEmphasis,
    lineHeight: 1.25,
  },
  subtitle: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    lineHeight: 1.25,
    overflowWrap: "anywhere",
  },
  section: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
  },
  sectionLabel: {
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: tokens.colorMuted,
  },
  choiceList: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
  },
  choiceButton: {
    height: "auto",
    paddingBlock: "5px",
    paddingInline: "8px",
    flexDirection: "column",
    alignItems: "flex-start",
    justifyContent: "flex-start",
    gap: "2px",
    textAlign: "left",
    whiteSpace: "normal",
    fontWeight: 500,
  },
  choiceTitle: {
    fontSize: tokens.fontSizeXs,
    fontWeight: 600,
    color: "inherit",
    lineHeight: 1.3,
  },
  choiceDescription: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    lineHeight: 1.3,
    overflowWrap: "anywhere",
  },
  footer: {
    display: "flex",
    justifyContent: "flex-end",
    paddingTop: "4px",
    borderTopWidth: 1,
    borderTopStyle: "solid",
    borderTopColor: tokens.colorDivider,
  },
  footerWithHint: {
    flexDirection: "column",
    alignItems: "stretch",
    gap: "6px",
  },
  footerHint: {
    fontSize: tokens.fontSizeXs,
    color: tokens.colorMuted,
    lineHeight: 1.3,
    overflowWrap: "anywhere",
  },
  footerAction: {
    alignSelf: "flex-end",
  },
});

export type CellInspectedPipe =
  | { kind: "workflow"; edge: WorkflowEdge }
  | { kind: "origin"; edge: ArtifactOriginEdge }
  | { kind: "card"; edge: ArtifactCardEdge };

export interface CellServicePipePreviewAction {
  readonly summary: string;
  readonly hint?: string;
  readonly actionLabel: string;
  readonly onInspect: () => void;
}

/**
 * How a card feed's remove action reads. Cutting a live output feed keeps
 * the card's current output as a Project snapshot, so the default is calm; a
 * card with nothing to keep is removed outright and says so (`destructive`).
 */
export interface CellCardPipeRemoveAction {
  readonly label: string;
  readonly hint?: string;
  readonly destructive?: boolean;
}

export type CellOriginRole = NonNullable<CellPipeModel["originRole"]>;

const DEFAULT_CARD_REMOVE_LABEL = "Unlink (keep snapshot)";
const DEFAULT_CARD_REMOVE_HINT =
  "Keeps the current output as a Project snapshot on the canvas (not saved to Library).";

export interface CellPipeInspectorProps {
  pipe: CellInspectedPipe;
  anchor: WorldPoint;
  editable: boolean;
  servicePreview?: CellServicePipePreviewAction | null;
  /** The card feed's remove action; defaults to unlinking and keeping a snapshot. */
  cardRemoveAction?: CellCardPipeRemoveAction | null;
  onClose: () => void;
  onUpdateWorkflowEdge: (edgeId: string, update: WorkflowEdgeUpdate) => void;
  onUpdateOriginCollectionMode: (
    originId: string,
    collectionMode: EdgeCollectionMode,
  ) => void;
  /**
   * What the value on an inspected origin is to the Graph it feeds
   * (`originRoleInGraph`), or null when its step is in none.
   */
  originRole?: OriginRoleInGraph | null;
  onUpdateOriginRole?: (originId: string, role: CellOriginRole) => void;
  onUpdateCardEdge: (edgeId: string, update: ArtifactCardEdgeUpdate) => void;
  onRemovePipe: (pipeId: string) => void;
}

function inspectorTitle(pipe: CellInspectedPipe): string {
  switch (pipe.kind) {
    case "workflow":
      return "Connection";
    case "origin":
      return "Artifact connection";
    case "card":
      return "Card feed";
  }
}

function inspectorSubtitle(pipe: CellInspectedPipe): string | null {
  switch (pipe.kind) {
    case "workflow":
      return pipe.edge.sourcePort ? `From ${pipe.edge.sourcePort}` : null;
    case "card":
      return pipe.edge.data?.sourcePortName
        ? `From ${pipe.edge.data.sourcePortName}`
        : null;
    case "origin":
      return null;
  }
}

export function CellPipeInspector({
  pipe,
  anchor,
  editable,
  servicePreview = null,
  cardRemoveAction = null,
  onClose,
  onUpdateWorkflowEdge,
  onUpdateOriginCollectionMode,
  originRole = null,
  onUpdateOriginRole,
  onUpdateCardEdge,
  onRemovePipe,
}: CellPipeInspectorProps) {
  const viewportApi = useCellViewportApi();

  React.useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const screen = viewportApi ? viewportApi.worldToScreen(anchor) : anchor;
  const viewportWidth =
    typeof window !== "undefined" ? window.innerWidth : 1280;
  const viewportHeight =
    typeof window !== "undefined" ? window.innerHeight : 800;

  const left = Math.max(
    VIEWPORT_MARGIN,
    Math.min(
      screen.x - POPOVER_WIDTH / 2,
      Math.max(
        VIEWPORT_MARGIN,
        viewportWidth - POPOVER_WIDTH - VIEWPORT_MARGIN,
      ),
    ),
  );
  const preferBelow =
    screen.y + VERTICAL_OFFSET + ESTIMATED_HEIGHT <=
    viewportHeight - VIEWPORT_MARGIN;
  const rawTop = preferBelow
    ? screen.y + VERTICAL_OFFSET
    : screen.y - VERTICAL_OFFSET - ESTIMATED_HEIGHT;
  const maxTop = Math.max(
    VIEWPORT_MARGIN,
    viewportHeight - ESTIMATED_HEIGHT - VIEWPORT_MARGIN,
  );
  const top = Math.max(VIEWPORT_MARGIN, Math.min(rawTop, maxTop));
  const maxHeight = Math.max(160, viewportHeight - VIEWPORT_MARGIN * 2);

  const title = inspectorTitle(pipe);
  const subtitle = inspectorSubtitle(pipe);

  return (
    <div
      role="dialog"
      aria-label={title}
      data-cell-canvas-chrome="true"
      data-cell-pipe-inspector={pipe.edge.id}
      onPointerDown={(event) => event.stopPropagation()}
      {...stylex.props(s.wrapper)}
      style={{ left, top, maxHeight }}
    >
      <Surface
        tone="raised"
        padding="none"
        shape="lg"
        xstyle={[overlay.popup, s.surface]}
      >
        <div {...stylex.props(s.header)}>
          <div {...stylex.props(s.headerTitles)}>
            <span {...stylex.props(s.title)}>{title}</span>
            {subtitle ? (
              <span {...stylex.props(s.subtitle)}>{subtitle}</span>
            ) : null}
          </div>
          <IconButton
            size="xs"
            variant="ghost"
            shape="round"
            label="Close connection editor"
            onClick={onClose}
          >
            <X size={14} />
          </IconButton>
        </div>

        {pipe.kind === "workflow" ? (
          <WorkflowPipeInspectorBody
            edge={pipe.edge}
            editable={editable}
            servicePreview={servicePreview}
            onClose={onClose}
            onUpdate={onUpdateWorkflowEdge}
            onRemove={(edgeId) => {
              onRemovePipe(edgeId);
              onClose();
            }}
          />
        ) : pipe.kind === "origin" ? (
          <OriginPipeInspectorBody
            edge={pipe.edge}
            editable={editable}
            onUpdateCollectionMode={onUpdateOriginCollectionMode}
            originRole={originRole}
            onUpdateRole={onUpdateOriginRole}
            onRemove={(edgeId) => {
              onRemovePipe(edgeId);
              onClose();
            }}
          />
        ) : (
          <CardPipeInspectorBody
            edge={pipe.edge}
            editable={editable}
            removeAction={cardRemoveAction}
            onUpdate={onUpdateCardEdge}
            onRemove={(edgeId) => {
              onRemovePipe(edgeId);
              onClose();
            }}
          />
        )}
      </Surface>
    </div>
  );
}

function CollectionModeSection({
  mode,
  disabled,
  onSelect,
}: {
  mode: EdgeCollectionMode;
  disabled: boolean;
  onSelect: (mode: EdgeCollectionMode) => void;
}) {
  return (
    <div {...stylex.props(s.section)}>
      <span {...stylex.props(s.sectionLabel)}>Collection</span>
      <SegmentedControl
        size="sm"
        aria-label="Collection"
        value={mode}
        disabled={disabled}
        options={[
          { value: "direct", label: "Whole list" },
          { value: "map", label: "Each item (map)" },
        ]}
        onValueChange={onSelect}
      />
    </div>
  );
}

/** Whether calls of the Graph keep this value, or each brings its own. */
function OriginRoleSection({
  origin: { role, graphName },
  disabled,
  onSelect,
}: {
  origin: OriginRoleInGraph;
  disabled: boolean;
  onSelect: (role: CellOriginRole) => void;
}) {
  const label = t("canvas.origin.role", { graph: graphName });
  return (
    <div {...stylex.props(s.section)} data-origin-role={role}>
      <span {...stylex.props(s.sectionLabel)}>{label}</span>
      <SegmentedControl
        size="sm"
        aria-label={label}
        value={role}
        disabled={disabled}
        options={[
          { value: "constant", label: t("canvas.origin.constant") },
          { value: "example", label: t("canvas.origin.example") },
        ]}
        onValueChange={onSelect}
      />
      <span aria-live="polite" {...stylex.props(s.choiceDescription)}>
        {t(
          role === "constant"
            ? "canvas.origin.constant.help"
            : "canvas.origin.example.help",
        )}
      </span>
    </div>
  );
}

function WorkflowPipeInspectorBody({
  edge,
  editable,
  servicePreview,
  onClose,
  onUpdate,
  onRemove,
}: {
  edge: WorkflowEdge;
  editable: boolean;
  servicePreview?: CellServicePipePreviewAction | null;
  onClose: () => void;
  onUpdate: (edgeId: string, update: WorkflowEdgeUpdate) => void;
  onRemove: (edgeId: string) => void;
}) {
  const issues = edge.data?.compatibilityIssues ?? [];
  const incompatible = issues.length > 0;
  const canEditRoute = editable && !incompatible;
  const enabled = edge.data?.enabled ?? true;
  const collectionMode = edge.data?.collectionMode ?? "direct";
  const showCollectionModes =
    (edge.data?.allowedCollectionModes?.length ?? 0) > 1;
  const choices = feedChoicesFromRouteOptions(
    edge.sourcePort,
    edge.data?.routeOptions ?? [],
  );
  const showFeedChoices =
    choices.length > 1 ||
    choices.some(
      (choice) =>
        Boolean(choice.route.projection) ||
        choice.route.conversionPath.length > 0,
    );

  return (
    <>
      {incompatible ? <Notice tone="danger">{issues.join(" ")}</Notice> : null}

      <div {...stylex.props(s.section)}>
        <Switch
          size="sm"
          label="Enabled"
          checked={enabled}
          disabled={!canEditRoute}
          onCheckedChange={(nextEnabled) =>
            onUpdate(edge.id, { enabled: nextEnabled })
          }
        />
      </div>

      {showCollectionModes ? (
        <CollectionModeSection
          mode={collectionMode}
          disabled={!canEditRoute}
          onSelect={(nextMode) =>
            onUpdate(edge.id, { collectionMode: nextMode })
          }
        />
      ) : null}

      {showFeedChoices ? (
        <div {...stylex.props(s.section)}>
          <span {...stylex.props(s.sectionLabel)}>Feed</span>
          <div {...stylex.props(s.choiceList)}>
            {choices.map((choice) => {
              const active =
                projectionsEqual(
                  edge.data?.projection,
                  choice.route.projection,
                ) &&
                conversionPathsEqual(
                  edge.data?.conversionPath ?? [],
                  choice.route.conversionPath,
                );
              return (
                <Button
                  key={choice.key}
                  size="xs"
                  variant="ghost"
                  block
                  pressed={active}
                  disabled={!canEditRoute}
                  xstyle={s.choiceButton}
                  onClick={() =>
                    onUpdate(edge.id, {
                      route: {
                        projection: choice.route.projection,
                        conversionPath: choice.route.conversionPath,
                      },
                    })
                  }
                >
                  <span {...stylex.props(s.choiceTitle)}>{choice.title}</span>
                  <span {...stylex.props(s.choiceDescription)}>
                    {choice.description}
                  </span>
                </Button>
              );
            })}
          </div>
        </div>
      ) : null}

      {servicePreview ? (
        <div {...stylex.props(s.section)} data-service-pipe-preview="">
          <span {...stylex.props(s.sectionLabel)}>Engine input</span>
          <span {...stylex.props(s.choiceDescription)}>
            {servicePreview.summary}
          </span>
          {servicePreview.hint ? (
            <span {...stylex.props(s.choiceDescription)}>
              {servicePreview.hint}
            </span>
          ) : null}
          <Button
            type="button"
            size="xs"
            variant="secondary"
            block
            onClick={() => {
              onClose();
              servicePreview.onInspect();
            }}
          >
            <Eye size={13} />
            {servicePreview.actionLabel}
          </Button>
        </div>
      ) : null}

      <div {...stylex.props(s.footer)}>
        <Button
          size="xs"
          variant="danger"
          disabled={!editable}
          onClick={() => onRemove(edge.id)}
        >
          Remove connection
        </Button>
      </div>
    </>
  );
}

function OriginPipeInspectorBody({
  edge,
  editable,
  originRole,
  onUpdateRole,
  onUpdateCollectionMode,
  onRemove,
}: {
  edge: ArtifactOriginEdge;
  editable: boolean;
  originRole: OriginRoleInGraph | null;
  onUpdateRole?: (originId: string, role: CellOriginRole) => void;
  onUpdateCollectionMode: (
    originId: string,
    collectionMode: EdgeCollectionMode,
  ) => void;
  onRemove: (edgeId: string) => void;
}) {
  const collectionMode = edge.data.collectionMode ?? "direct";
  const showCollectionModes =
    (edge.data.allowedCollectionModes?.length ?? 0) > 1;

  return (
    <>
      {edge.data.sourceNames?.length ? (
        <ol {...stylex.props(s.sources)}>
          {edge.data.sourceNames.map((name, index) => (
            <li key={index}>{name}</li>
          ))}
        </ol>
      ) : null}
      {showCollectionModes ? (
        <CollectionModeSection
          mode={collectionMode}
          disabled={!editable}
          onSelect={(nextMode) =>
            onUpdateCollectionMode(edge.data.originId, nextMode)
          }
        />
      ) : null}

      {originRole ? (
        <OriginRoleSection
          origin={originRole}
          disabled={!editable || !onUpdateRole}
          onSelect={(role) => onUpdateRole?.(edge.data.originId, role)}
        />
      ) : null}

      <div {...stylex.props(s.footer)}>
        <Button
          size="xs"
          variant="danger"
          disabled={!editable}
          onClick={() => onRemove(edge.id)}
        >
          Disconnect
        </Button>
      </div>
    </>
  );
}

function CardPipeInspectorBody({
  edge,
  editable,
  removeAction,
  onUpdate,
  onRemove,
}: {
  edge: ArtifactCardEdge;
  editable: boolean;
  removeAction: CellCardPipeRemoveAction | null;
  onUpdate: (edgeId: string, update: ArtifactCardEdgeUpdate) => void;
  onRemove: (edgeId: string) => void;
}) {
  const choices = feedChoicesFromRouteOptions(
    edge.data?.sourcePortName ?? "",
    edge.data?.routeOptions ?? [],
  );
  const destructive = removeAction?.destructive === true;
  const removeLabel = removeAction?.label ?? DEFAULT_CARD_REMOVE_LABEL;
  // A destructive action shows only the hint its caller wrote; the default
  // hint promises a snapshot, which a destructive removal does not keep.
  const removeHint = destructive
    ? removeAction?.hint
    : (removeAction?.hint ?? DEFAULT_CARD_REMOVE_HINT);

  return (
    <>
      {choices.length > 0 ? (
        <div {...stylex.props(s.section)}>
          <span {...stylex.props(s.sectionLabel)}>Feed</span>
          <div {...stylex.props(s.choiceList)}>
            {choices.map((choice) => {
              const active = projectionsEqual(
                edge.data?.projection,
                choice.route.projection,
              );
              return (
                <Button
                  key={choice.key}
                  size="xs"
                  variant="ghost"
                  block
                  pressed={active}
                  disabled={!editable}
                  xstyle={s.choiceButton}
                  onClick={() =>
                    onUpdate(edge.id, {
                      projection: choice.route.projection ?? null,
                    })
                  }
                >
                  <span {...stylex.props(s.choiceTitle)}>{choice.title}</span>
                  <span {...stylex.props(s.choiceDescription)}>
                    {choice.description}
                  </span>
                </Button>
              );
            })}
          </div>
        </div>
      ) : null}

      <div
        data-card-remove-action={destructive ? "destructive" : "keep"}
        {...stylex.props(s.footer, removeHint ? s.footerWithHint : null)}
      >
        {removeHint ? (
          <span data-card-remove-hint="" {...stylex.props(s.footerHint)}>
            {removeHint}
          </span>
        ) : null}
        <Button
          size="xs"
          variant={destructive ? "danger" : "secondary"}
          disabled={!editable}
          xstyle={s.footerAction}
          onClick={() => onRemove(edge.id)}
        >
          {removeLabel}
        </Button>
      </div>
    </>
  );
}
