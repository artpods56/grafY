"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowUpRight,
  Plus,
  RotateCcw,
  Search,
  Upload,
  Workflow,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { BrandLoader } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";
import {
  useWorkspaceContext,
  workspaceDisplayName,
} from "@/features/workspaces/WorkspaceLayout";
import {
  filterGraphsByQuery,
  graphAgeLabel,
  sortGraphsByRecency,
} from "@/features/workspaces/WorkspaceGraphPanel";
import {
  NEW_PROJECT_ROUTE_ID,
  workbenchProjectPath,
} from "@/features/workbench/routes";
import {
  useProjectSummaryRefresh,
  useWorkspaceProjects,
} from "@/hooks/use-api";
import {
  importProject,
  type ImportProjectRequest,
  type ProjectImportWarning,
  type SavedGraphSummary,
} from "@/lib/api";

import { GraphViewToggle } from "./GraphViewToggle";
import { browserStyles } from "./WorkspaceGraphBrowser.styles";
import { useGraphBrowserFilters } from "./use-graph-browser-filters";

const RECENT_GRAPH_LIMIT = 8;

function projectStepLabel(count: number): string {
  return `${count} ${count === 1 ? "step" : "steps"}`;
}

function readFileText(file: File): Promise<string> {
  if (typeof file.text === "function") {
    return file.text();
  }
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error("Could not read file."));
    reader.readAsText(file);
  });
}

function GraphRow({
  graph,
  workspaceSlug,
  workspaceName,
}: {
  graph: SavedGraphSummary;
  workspaceSlug: string;
  workspaceName: string;
}) {
  return (
    <li {...stylex.props(browserStyles.listItem)}>
      {/* The marker is what lets `rowArrow` answer this row's own hover. */}
      <Link
        href={workbenchProjectPath(workspaceSlug, graph.id)}
        aria-label={`Open ${graph.name} in ${workspaceName}`}
        {...stylex.props(browserStyles.row, stylex.defaultMarker())}
      >
        <span {...stylex.props(browserStyles.rowIcon)} aria-hidden="true">
          <Workflow size={15} />
        </span>
        <span
          {...stylex.props(browserStyles.rowTruncate, browserStyles.rowTitle)}
        >
          {graph.name}
        </span>
        <span
          {...stylex.props(browserStyles.rowTruncate, browserStyles.rowMeta)}
        >
          {projectStepLabel(graph.node_count)}
        </span>
        <span
          {...stylex.props(browserStyles.rowTruncate, browserStyles.rowAge)}
        >
          {graphAgeLabel(graph.updated_at)}
        </span>
        <ArrowUpRight
          size={15}
          aria-hidden="true"
          {...stylex.props(browserStyles.rowArrow)}
        />
      </Link>
    </li>
  );
}

/**
 * The search text and the Recent/All choice live in the address, so a reload,
 * a shared link, or Back lands on the same list. See
 * {@link useGraphBrowserFilters} for how the field and the address stay in step
 * with typing.
 *
 * The filter state comes from `useSearchParams`, so the browser sits behind a
 * Suspense boundary: the shell renders before the address is known.
 */
export function WorkspaceGraphBrowser() {
  return (
    <React.Suspense fallback={<GraphBrowserLoadingShell />}>
      <WorkspaceGraphBrowserContent />
    </React.Suspense>
  );
}

function WorkspaceGraphBrowserContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // A revoked Project room lands here with `?notice=revoked` (slice 06a).
  const revokedNotice = searchParams.get("notice") === "revoked";
  const dismissRevokedNotice = () => {
    const next = new URLSearchParams(searchParams.toString());
    next.delete("notice");
    const query = next.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, {
      scroll: false,
    });
  };
  const { workspace } = useWorkspaceContext();
  const { data, error, isLoading, mutate } = useWorkspaceProjects(workspace.id);
  const refreshProjects = useProjectSummaryRefresh();
  const { query, view, setQuery, setView, searchFieldRef } =
    useGraphBrowserFilters();
  const importInputRef = React.useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [importError, setImportError] = React.useState<string | null>(null);
  const [importResultWithWarnings, setImportResultWithWarnings] =
    React.useState<{
      projectId: string;
      projectName: string;
      warnings: readonly ProjectImportWarning[];
    } | null>(null);

  const workspaceName = workspaceDisplayName(workspace);
  const workspaceBadgeLabel =
    workspace.kind === "personal" ? "Personal" : workspaceName;
  const canCreate = workspace.capabilities.includes("create_project");
  const graphs = React.useMemo(
    () => filterGraphsByQuery(sortGraphsByRecency(data?.projects ?? []), query),
    [data, query],
  );
  const visibleGraphs =
    view === "recent" ? graphs.slice(0, RECENT_GRAPH_LIMIT) : graphs;

  const startGraph = () => {
    if (!canCreate) return;
    router.push(workbenchProjectPath(workspace.slug, NEW_PROJECT_ROUTE_ID));
  };

  const triggerImportPicker = () => {
    if (!canCreate || importing) return;
    importInputRef.current?.click();
  };

  const handleImportFileChange = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || !canCreate || importing) return;

    setImportError(null);
    setImportResultWithWarnings(null);

    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFileText(file));
    } catch {
      setImportError("The selected file is not valid JSON.");
      return;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      setImportError("The selected file is not a valid Grafy project export.");
      return;
    }

    setImporting(true);
    try {
      const response = await importProject(
        workspace.id,
        parsed as ImportProjectRequest,
      );
      await refreshProjects(workspace.id);
      if (response.warnings && response.warnings.length > 0) {
        setImportResultWithWarnings({
          projectId: response.project.id,
          projectName: response.project.name,
          warnings: response.warnings,
        });
      } else {
        router.push(workbenchProjectPath(workspace.slug, response.project.id));
      }
    } catch (caught: unknown) {
      setImportError(
        caught instanceof Error
          ? caught.message
          : "The project could not be imported.",
      );
    } finally {
      setImporting(false);
    }
  };

  return (
    <div {...stylex.props(browserStyles.root)}>
      <header {...stylex.props(browserStyles.topBar)}>
        <div {...stylex.props(browserStyles.topBarInner)}>
          <div {...stylex.props(browserStyles.topBarTitleGroup)}>
            <h1 {...stylex.props(browserStyles.pageTitle)}>Projects</h1>
            <span {...stylex.props(browserStyles.workspaceBadge)}>
              {workspaceBadgeLabel}
            </span>
          </div>
          <div {...stylex.props(browserStyles.topBarActions)}>
            <label {...stylex.props(browserStyles.search)}>
              <Search size={14} aria-hidden="true" />
              <input
                ref={searchFieldRef}
                type="search"
                defaultValue={query}
                aria-label="Search projects"
                placeholder="Search projects…"
                {...stylex.props(browserStyles.searchInput)}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
            </label>
            <input
              ref={importInputRef}
              type="file"
              accept=".json,application/json"
              aria-label="Import project JSON file"
              {...stylex.props(browserStyles.hiddenFileInput)}
              onChange={(event) => void handleImportFileChange(event)}
            />
            <Button
              variant="secondary"
              size="md"
              xstyle={[phoneTouch.on, browserStyles.headerAction]}
              disabled={!canCreate || importing}
              title={
                canCreate
                  ? "Import a portable Grafy project JSON file"
                  : "You do not have permission to create a project in this workspace."
              }
              onClick={triggerImportPicker}
            >
              <Upload size={14} aria-hidden="true" />
              {importing ? "Importing…" : "Import JSON"}
            </Button>
            <Button
              variant="primary"
              size="md"
              xstyle={[phoneTouch.on, browserStyles.headerAction]}
              disabled={!canCreate}
              title={
                canCreate
                  ? undefined
                  : "You do not have permission to create a project in this workspace."
              }
              onClick={startGraph}
            >
              <Plus size={14} aria-hidden="true" />
              New project
            </Button>
          </div>
        </div>
      </header>

      <main {...stylex.props(browserStyles.main)}>
        {revokedNotice ? (
          <Notice
            tone="warning"
            variant="inline"
            xstyle={browserStyles.importNotice}
            onDismiss={dismissRevokedNotice}
          >
            {t("project.revoked")}
          </Notice>
        ) : null}
        {importError ? (
          <Notice
            tone="danger"
            variant="inline"
            xstyle={browserStyles.importNotice}
            onDismiss={() => setImportError(null)}
          >
            {importError}
          </Notice>
        ) : null}
        {importResultWithWarnings ? (
          <Notice
            tone="warning"
            variant="inline"
            xstyle={browserStyles.importNotice}
            action={
              <Button
                size="xs"
                variant="secondary"
                onClick={() =>
                  router.push(
                    workbenchProjectPath(
                      workspace.slug,
                      importResultWithWarnings.projectId,
                    ),
                  )
                }
              >
                Open project
              </Button>
            }
            onDismiss={() => setImportResultWithWarnings(null)}
          >
            <div>
              Imported &ldquo;{importResultWithWarnings.projectName}&rdquo; with{" "}
              {importResultWithWarnings.warnings.length}{" "}
              {importResultWithWarnings.warnings.length === 1
                ? "warning"
                : "warnings"}
              :
              <ul {...stylex.props(browserStyles.importWarningList)}>
                {importResultWithWarnings.warnings.map((warning, index) => (
                  <li key={`${warning.code}-${index}`}>{warning.message}</li>
                ))}
              </ul>
            </div>
          </Notice>
        ) : null}
        <section
          aria-label="Workspace projects"
          {...stylex.props(browserStyles.card)}
        >
          <div {...stylex.props(browserStyles.viewBar)}>
            <GraphViewToggle value={view} onValueChange={setView} />
            {data ? (
              <span {...stylex.props(browserStyles.count)}>
                {graphs.length} {graphs.length === 1 ? "project" : "projects"}
              </span>
            ) : null}
          </div>

          {!data && isLoading ? (
            <GraphBrowserLoadingBlock label="Loading projects" />
          ) : !data && error ? (
            <section role="alert" {...stylex.props(browserStyles.state)}>
              <span
                {...stylex.props(browserStyles.stateIcon)}
                aria-hidden="true"
              >
                <Workflow size={16} />
              </span>
              <div>
                <h2 {...stylex.props(browserStyles.stateTitle)}>
                  Projects couldn&apos;t be loaded
                </h2>
                <p {...stylex.props(browserStyles.stateBody)}>
                  Check your connection, then try again.
                </p>
              </div>
              <Button
                variant="secondary"
                size="md"
                xstyle={[phoneTouch.on, browserStyles.stateAction]}
                onClick={() => void mutate()}
              >
                <RotateCcw size={14} aria-hidden="true" /> Retry
              </Button>
            </section>
          ) : data?.projects.length === 0 ? (
            <section
              {...stylex.props(browserStyles.state, browserStyles.stateEmpty)}
            >
              <span
                {...stylex.props(browserStyles.stateIcon)}
                aria-hidden="true"
              >
                <Workflow size={16} />
              </span>
              <div>
                <h2 {...stylex.props(browserStyles.stateTitle)}>
                  No projects yet
                </h2>
                <p {...stylex.props(browserStyles.stateBody)}>
                  Create your first project in {workspaceName}.
                </p>
              </div>
              {canCreate ? (
                <Button
                  variant="secondary"
                  size="md"
                  xstyle={[phoneTouch.on, browserStyles.stateAction]}
                  onClick={startGraph}
                >
                  <Plus size={14} aria-hidden="true" /> New project
                </Button>
              ) : null}
            </section>
          ) : visibleGraphs.length === 0 ? (
            <section
              {...stylex.props(browserStyles.state, browserStyles.stateEmpty)}
            >
              <span
                {...stylex.props(browserStyles.stateIcon)}
                aria-hidden="true"
              >
                <Search size={16} />
              </span>
              <div>
                <h2 {...stylex.props(browserStyles.stateTitle)}>
                  No projects match your search
                </h2>
                <p {...stylex.props(browserStyles.stateBody)}>
                  Try another project name.
                </p>
              </div>
              <Button
                variant="secondary"
                size="md"
                xstyle={[phoneTouch.on, browserStyles.stateAction]}
                onClick={() => setQuery("")}
              >
                Clear search
              </Button>
            </section>
          ) : (
            <ul
              aria-label={`${view === "recent" ? "Recent" : "All"} projects`}
              {...stylex.props(browserStyles.list)}
            >
              {visibleGraphs.map((graph) => (
                <GraphRow
                  key={graph.id}
                  graph={graph}
                  workspaceSlug={workspace.slug}
                  workspaceName={workspaceName}
                />
              ))}
            </ul>
          )}
        </section>

        {data && error ? (
          <Notice
            tone="neutral"
            variant="inline"
            xstyle={browserStyles.partialNotice}
            action={
              <Button size="xs" variant="ghost" onClick={() => void mutate()}>
                Retry
              </Button>
            }
          >
            The latest project list could not be refreshed.
          </Notice>
        ) : null}
      </main>
    </div>
  );
}

/** The list's own loading state, and the shell shown while the address settles. */
function GraphBrowserLoadingBlock({ label }: { label: string }) {
  return (
    <div role="status" {...stylex.props(browserStyles.loading)}>
      <BrandLoader size={36} label={label} />
      <span>{label}…</span>
    </div>
  );
}

function GraphBrowserLoadingShell() {
  return (
    <div {...stylex.props(browserStyles.root)}>
      <header {...stylex.props(browserStyles.topBar)}>
        <div {...stylex.props(browserStyles.topBarInner)}>
          <div {...stylex.props(browserStyles.topBarTitleGroup)}>
            <h1 {...stylex.props(browserStyles.pageTitle)}>Projects</h1>
          </div>
        </div>
      </header>
      <main {...stylex.props(browserStyles.main)}>
        <section {...stylex.props(browserStyles.card)}>
          <GraphBrowserLoadingBlock label="Loading projects" />
        </section>
      </main>
    </div>
  );
}
