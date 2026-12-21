"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { MoreHorizontal, Plus, Search, Star, Trash2 } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import useSWR from "swr";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { phoneTouch } from "@/components/ui/touch-target";
import { formatRelative, t } from "@/lib/i18n";
import {
  useWorkspaceContext,
  workspaceSelectorLabel,
} from "@/features/workspaces/WorkspaceLayout";
import {
  useProjectActions,
  type ProjectAction,
  type ProjectActionTarget,
  type ProjectNotice,
} from "@/features/workspaces/project-action-dialogs";
import { projectActionPermissions } from "@/features/workspaces/project-actions";
import { ProjectRowMenu } from "@/features/workspaces/ProjectRowMenu";
import {
  NEW_PROJECT_ROUTE_ID,
  workbenchProjectPath,
} from "@/features/workbench/routes";
import {
  useMyProjects,
  useProjectFolders,
  useProjectSummaryRefresh,
} from "@/hooks/use-api";
import {
  type ImportProjectRequest,
  type ProjectBrowserItem,
  type ProjectImportWarning,
} from "@/lib/api";
import {
  importProject,
  listProjectTrash,
  restoreProjectFromTrash,
} from "@/lib/api/projects";

import { GraphViewToggle } from "./GraphViewToggle";
import { browserStyles as s } from "./WorkspaceGraphBrowser.styles";
import { selectProjects } from "./browser-filters";
import { useGraphBrowserFilters } from "./use-graph-browser-filters";

/** Rows rendered at once; more join as the list scrolls (W3). */
export const PROJECT_ROW_PAGE = 200;
const SKELETON_ROWS = 6;

function readFileText(file: File): Promise<string> {
  if (typeof file.text === "function") return file.text();
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () =>
      reject(reader.error ?? new Error("Could not read file."));
    reader.readAsText(file);
  });
}

function rowMeta(project: ProjectBrowserItem): string {
  return t("projects.row.meta", {
    graphs: t("projects.count.graphs", { count: project.graph_count }),
    steps: t("projects.count.steps", { count: project.node_count }),
    when: formatRelative(project.updated_at),
  });
}

function actionTarget(project: ProjectBrowserItem): ProjectActionTarget {
  return {
    id: project.id,
    name: project.name,
    starred: project.starred,
    archived: project.archived,
    folderId: project.folder?.id ?? null,
  };
}

/**
 * The Projects page (W3). The search text, the view and the folder live in
 * the address, so a reload, a shared link, or Back lands on the same list.
 * The filter state comes from `useSearchParams`, so the page sits behind a
 * Suspense boundary.
 */
export function WorkspaceGraphBrowser() {
  return (
    <React.Suspense fallback={<LoadingShell />}>
      <WorkspaceGraphBrowserContent />
    </React.Suspense>
  );
}

function WorkspaceGraphBrowserContent() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { workspace, workspaces } = useWorkspaceContext();
  const { data, error, isLoading, mutate } = useMyProjects();
  const { data: folderData } = useProjectFolders(workspace.id);
  const refreshProjects = useProjectSummaryRefresh();
  const { query, view, folder, setQuery, setView, setFolder, searchFieldRef } =
    useGraphBrowserFilters();
  const importInputRef = React.useRef<HTMLInputElement | null>(null);
  const [importing, setImporting] = React.useState(false);
  const [notice, setNotice] = React.useState<ProjectNotice | null>(null);
  const [importWarnings, setImportWarnings] = React.useState<{
    projectId: string;
    projectName: string;
    warnings: readonly ProjectImportWarning[];
  } | null>(null);

  const workspaceName = workspaceSelectorLabel(workspace);
  const [trashOpen, setTrashOpen] = React.useState(false);
  const canCreate = workspace.capabilities.includes("create_project");
  const permissions = projectActionPermissions(workspace.capabilities);
  const folders = folderData?.folders ?? [];

  React.useEffect(() => {
    document.title = t("projects.documentTitle", { workspace: workspaceName });
  }, [workspaceName]);

  const inWorkspace = React.useMemo(
    () =>
      (data?.projects ?? []).filter(
        (project) => project.location.id === workspace.id,
      ),
    [data, workspace.id],
  );
  const rows = React.useMemo(
    () => selectProjects(inWorkspace, { query, view, folder }),
    [inWorkspace, query, view, folder],
  );

  const openProject = React.useCallback(
    (slug: string, projectId: string) =>
      router.push(workbenchProjectPath(slug, projectId)),
    [router],
  );
  const { act, dialogs } = useProjectActions({
    workspace,
    workspaces,
    onChanged: () =>
      Promise.all([mutate(), refreshProjects(workspace.id)]).then(
        () => undefined,
      ),
    notify: setNotice,
    onOpen: openProject,
  });

  // A revoked Project room lands here with `?notice=revoked` (slice 06a).
  const revokedNotice = searchParams.get("notice") === "revoked";
  const dismissRevokedNotice = () => {
    const next = new URLSearchParams(searchParams.toString());
    next.delete("notice");
    const rest = next.toString();
    router.replace(rest ? `${pathname}?${rest}` : pathname, { scroll: false });
  };

  const startProject = () => {
    if (!canCreate) return;
    router.push(workbenchProjectPath(workspace.slug, NEW_PROJECT_ROUTE_ID));
  };

  const handleImportFile = async (
    event: React.ChangeEvent<HTMLInputElement>,
  ) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = "";
    if (!file || !canCreate || importing) return;
    setNotice(null);
    setImportWarnings(null);
    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFileText(file));
    } catch {
      setNotice({ tone: "error", message: t("projects.import.invalidJson") });
      return;
    }
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      Array.isArray(parsed)
    ) {
      setNotice({ tone: "error", message: t("projects.import.invalidFile") });
      return;
    }
    setImporting(true);
    try {
      const response = await importProject(
        workspace.id,
        parsed as ImportProjectRequest,
      );
      await Promise.all([mutate(), refreshProjects(workspace.id)]);
      if (response.warnings && response.warnings.length > 0) {
        setImportWarnings({
          projectId: response.project.id,
          projectName: response.project.name,
          warnings: response.warnings,
        });
      } else {
        openProject(workspace.slug, response.project.id);
      }
    } catch (caught: unknown) {
      setNotice({
        tone: "error",
        message:
          caught instanceof Error && caught.message
            ? caught.message
            : t("projects.import.failed"),
      });
    } finally {
      setImporting(false);
    }
  };

  return (
    <div {...stylex.props(s.root)}>
      <div {...stylex.props(s.content)}>
        <header {...stylex.props(s.header)}>
          <h1 {...stylex.props(s.title)}>{t("projects.title")}</h1>
          <label data-page-search="" {...stylex.props(s.search)}>
            <Search size={14} aria-hidden="true" />
            <input
              ref={searchFieldRef}
              type="search"
              defaultValue={query}
              aria-label={t("projects.search")}
              placeholder={t("projects.search")}
              {...stylex.props(s.searchInput)}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
          {permissions.canDelete && (
            <>
              <IconButton
                label={t("projects.trash")}
                variant="ghost"
                size="md"
                xstyle={phoneTouch.square}
                onClick={() => setTrashOpen(true)}
              >
                <Trash2 size={16} aria-hidden="true" />
              </IconButton>
              {trashOpen && (
                <ProjectTrash
                  key={workspace.id}
                  workspaceId={workspace.id}
                  close={() => setTrashOpen(false)}
                  onRestored={(name) => {
                    setTrashOpen(false);
                    setNotice({
                      tone: "success",
                      message: t("projects.trash.restored", { name }),
                    });
                    void Promise.all([
                      mutate(),
                      refreshProjects(workspace.id),
                    ]).catch(() =>
                      setNotice({
                        tone: "error",
                        message: t("projects.refreshFailed"),
                      }),
                    );
                  }}
                />
              )}
            </>
          )}
          {canCreate ? (
            <>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                aria-label={t("projects.import.field")}
                {...stylex.props(s.hiddenFileInput)}
                onChange={(event) => void handleImportFile(event)}
              />
              <Menu>
                <MenuTrigger
                  render={
                    <IconButton
                      label={t("projects.more")}
                      variant="ghost"
                      size="md"
                      xstyle={phoneTouch.square}
                    />
                  }
                >
                  <MoreHorizontal size={16} aria-hidden="true" />
                </MenuTrigger>
                <MenuContent aria-label={t("projects.more")} align="end">
                  <MenuItem
                    disabled={importing}
                    onClick={() => importInputRef.current?.click()}
                  >
                    {importing ? t("projects.importing") : t("projects.import")}
                  </MenuItem>
                </MenuContent>
              </Menu>
              <Button
                variant="primary"
                size="md"
                xstyle={[phoneTouch.on, s.newProject]}
                onClick={startProject}
              >
                <Plus size={14} aria-hidden="true" />
                {t("projects.new")}
              </Button>
            </>
          ) : null}
        </header>

        <div {...stylex.props(s.bar)}>
          <GraphViewToggle value={view} onValueChange={setView} />
          <span {...stylex.props(s.barSpacer)} />
          {folders.length > 0 ? (
            <label {...stylex.props(s.folder)}>
              {t("projects.folder.label")}
              <Select
                size="sm"
                value={folder ?? ""}
                options={[
                  { value: "", label: t("projects.folder.all") },
                  ...folders.map((option) => ({
                    value: option.id,
                    label: option.name,
                  })),
                ]}
                onValueChange={(next) => setFolder(next || null)}
              />
            </label>
          ) : null}
          {data ? (
            <span {...stylex.props(s.count)}>
              {t("projects.count.total", { count: rows.length })}
            </span>
          ) : null}
        </div>

        {revokedNotice ? (
          <Notice
            tone="warning"
            variant="inline"
            xstyle={s.notice}
            onDismiss={dismissRevokedNotice}
          >
            {t("project.revoked")}
          </Notice>
        ) : null}
        {notice ? (
          <Notice
            tone={notice.tone === "error" ? "danger" : "neutral"}
            variant="inline"
            xstyle={s.notice}
            action={
              notice.action ? (
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => {
                    setNotice(null);
                    notice.action?.onSelect();
                  }}
                >
                  {notice.action.label}
                </Button>
              ) : undefined
            }
            onDismiss={() => setNotice(null)}
          >
            {notice.message}
          </Notice>
        ) : null}
        {importWarnings ? (
          <Notice
            tone="warning"
            variant="inline"
            xstyle={s.notice}
            action={
              <Button
                size="xs"
                variant="secondary"
                onClick={() =>
                  openProject(workspace.slug, importWarnings.projectId)
                }
              >
                {t("projects.openProject")}
              </Button>
            }
            onDismiss={() => setImportWarnings(null)}
          >
            <div>
              {t("projects.import.warnings", {
                name: importWarnings.projectName,
                count: importWarnings.warnings.length,
              })}
              <ul {...stylex.props(s.warningList)}>
                {importWarnings.warnings.map((warning, index) => (
                  <li key={`${warning.code}-${index}`}>{warning.message}</li>
                ))}
              </ul>
            </div>
          </Notice>
        ) : null}

        {!data && (isLoading || !error) ? (
          <SkeletonRows />
        ) : !data && error ? (
          <Notice
            tone="danger"
            variant="inline"
            action={
              <Button
                size="xs"
                variant="secondary"
                onClick={() => void mutate()}
              >
                {t("projects.tryAgain")}
              </Button>
            }
          >
            {t("projects.loadFailed")}
          </Notice>
        ) : inWorkspace.length === 0 ? (
          <section {...stylex.props(s.state)}>
            <h2 {...stylex.props(s.stateTitle)}>{t("projects.empty.title")}</h2>
            <p {...stylex.props(s.stateBody)}>{t("projects.empty.body")}</p>
            {canCreate ? (
              <Button
                variant="secondary"
                size="md"
                xstyle={phoneTouch.on}
                onClick={startProject}
              >
                <Plus size={14} aria-hidden="true" />
                {t("projects.new")}
              </Button>
            ) : null}
          </section>
        ) : rows.length === 0 ? (
          <section {...stylex.props(s.state)}>
            <p {...stylex.props(s.stateBody)}>
              {query.trim()
                ? t("projects.noMatch", { query: query.trim() })
                : view === "archived"
                  ? t("projects.archivedEmpty")
                  : view === "starred"
                    ? t("projects.starredEmpty")
                    : t("projects.folderEmpty")}
            </p>
            {query.trim() ? (
              <Button
                variant="secondary"
                size="md"
                xstyle={phoneTouch.on}
                onClick={() => setQuery("")}
              >
                {t("projects.clearSearch")}
              </Button>
            ) : null}
          </section>
        ) : (
          <ProjectRows
            rows={rows}
            searchRef={searchFieldRef}
            workspaceSlug={workspace.slug}
            permissions={permissions}
            onAction={(action, project, returnFocus) =>
              act(action, actionTarget(project), returnFocus)
            }
          />
        )}

        {data && error ? (
          <Notice
            tone="neutral"
            variant="inline"
            xstyle={s.notice}
            action={
              <Button size="xs" variant="ghost" onClick={() => void mutate()}>
                {t("projects.tryAgain")}
              </Button>
            }
          >
            {t("projects.refreshFailed")}
          </Notice>
        ) : null}
      </div>
      {dialogs}
    </div>
  );
}

/**
 * The rows, with one roving focus stop: ↑/↓ move, Enter opens, S stars, F2
 * renames and `.` opens the row menu (W3). Past {@link PROJECT_ROW_PAGE} rows
 * the list renders a page at a time as it scrolls.
 */
function ProjectRows({
  rows,
  searchRef,
  workspaceSlug,
  permissions,
  onAction,
}: {
  rows: readonly ProjectBrowserItem[];
  searchRef: React.RefObject<HTMLInputElement | null>;
  workspaceSlug: string;
  permissions: ReturnType<typeof projectActionPermissions>;
  onAction: (
    action: ProjectAction,
    project: ProjectBrowserItem,
    returnFocus?: () => HTMLElement | null,
  ) => void;
}) {
  const [focusedId, setFocusedId] = React.useState<string | null>(null);
  const [menuId, setMenuId] = React.useState<string | null>(null);
  const [limit, setLimit] = React.useState(PROJECT_ROW_PAGE);
  const listRef = React.useRef<HTMLUListElement | null>(null);
  const sentinelRef = React.useRef<HTMLLIElement | null>(null);
  const shown = rows.slice(0, limit);
  const activeId =
    focusedId !== null && shown.some((row) => row.id === focusedId)
      ? focusedId
      : (rows[0]?.id ?? null);

  React.useEffect(() => {
    const sentinel = sentinelRef.current;
    if (!sentinel || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        setLimit((current) => current + PROJECT_ROW_PAGE);
      }
    });
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [rows.length, limit]);

  const rowDestination = React.useCallback(
    (row: Element) => {
      const next = row.nextElementSibling;
      const neighbor = next?.hasAttribute("data-project-row")
        ? next
        : row.previousElementSibling;
      return neighbor instanceof HTMLElement ? neighbor : searchRef.current;
    },
    [searchRef],
  );

  function captureRowFocus(row: HTMLElement) {
    const neighbor = rowDestination(row);
    return () => (row.isConnected ? row : neighbor);
  }

  // React detaches this stable ref before removing its row. Move only focus
  // owned by that row, so a filter change leaves the search field alone.
  const keepFocus = React.useCallback(
    (row: HTMLLIElement | null) => {
      if (!row) return;
      return () => {
        if (!row.contains(document.activeElement)) return;
        const next = rowDestination(row);
        setFocusedId(next?.dataset.projectRow ?? null);
        next?.focus();
      };
    },
    [rowDestination],
  );

  const focusRow = (id: string) => {
    setFocusedId(id);
    const index = rows.findIndex((row) => row.id === id);
    if (index >= limit) setLimit(index + 1);
    window.requestAnimationFrame(() => {
      listRef.current
        ?.querySelector<HTMLElement>(`[data-project-row="${CSS.escape(id)}"]`)
        ?.focus();
    });
  };

  const onKeyDown = (
    event: React.KeyboardEvent<HTMLLIElement>,
    project: ProjectBrowserItem,
  ) => {
    if (
      event.target !== event.currentTarget ||
      event.nativeEvent.isComposing ||
      event.altKey ||
      event.ctrlKey ||
      event.metaKey
    )
      return;
    if (event.shiftKey && event.key !== "F10") return;
    const index = rows.findIndex((row) => row.id === project.id);
    const key = event.key;
    if (key === "ArrowDown" || key === "ArrowUp") {
      event.preventDefault();
      const next = rows[index + (key === "ArrowDown" ? 1 : -1)];
      if (next) focusRow(next.id);
    } else if (event.repeat) {
      return;
    } else if (key === "Enter") {
      event.preventDefault();
      onAction("open", project);
    } else if (key === "s" || key === "S") {
      event.preventDefault();
      onAction("star", project);
    } else if (key === "F2") {
      event.preventDefault();
      if (permissions.canEdit) {
        onAction("rename", project, captureRowFocus(event.currentTarget));
      }
    } else if (
      key === "." ||
      key === "ContextMenu" ||
      (event.shiftKey && key === "F10")
    ) {
      event.preventDefault();
      setMenuId(project.id);
    }
  };

  return (
    <ul ref={listRef} aria-label={t("projects.list")} {...stylex.props(s.list)}>
      {shown.map((project) => (
        <li
          key={project.id}
          ref={keepFocus}
          data-project-row={project.id}
          aria-keyshortcuts="ContextMenu Shift+F10 . S F2"
          tabIndex={project.id === activeId ? 0 : -1}
          onFocus={() => setFocusedId(project.id)}
          onKeyDown={(event) => onKeyDown(event, project)}
          {...stylex.props(s.row)}
        >
          <IconButton
            label={t(
              project.starred ? "projects.star.remove" : "projects.star.add",
              { name: project.name },
            )}
            aria-pressed={project.starred}
            variant="ghost"
            size="sm"
            tabIndex={-1}
            xstyle={[phoneTouch.square, project.starred ? s.starOn : s.star]}
            onClick={() => onAction("star", project)}
          >
            <Star
              size={15}
              aria-hidden="true"
              fill={project.starred ? "currentColor" : "none"}
            />
          </IconButton>
          <Link
            href={workbenchProjectPath(workspaceSlug, project.id)}
            tabIndex={-1}
            {...stylex.props(s.open)}
          >
            <span {...stylex.props(s.name)}>{project.name}</span>
            {project.folder ? (
              <span {...stylex.props(s.chip)}>{project.folder.name}</span>
            ) : null}
            <span {...stylex.props(s.meta)}>{rowMeta(project)}</span>
          </Link>
          <ProjectRowMenu
            project={actionTarget(project)}
            permissions={permissions}
            open={menuId === project.id}
            onOpenChange={(open) => setMenuId(open ? project.id : null)}
            onAction={(action, returnFocus) =>
              onAction(action, project, returnFocus)
            }
            captureRowFocus={captureRowFocus}
          />
        </li>
      ))}
      {rows.length > shown.length ? (
        <li
          ref={sentinelRef}
          aria-hidden="true"
          {...stylex.props(s.sentinel)}
        />
      ) : null}
    </ul>
  );
}

function SkeletonRows() {
  return (
    // The status role would replace the list role, orphaning the rows, so the
    // region announces the load and the placeholder rows stay out of the tree.
    <div role="status" aria-label={t("projects.loading")}>
      <ul aria-hidden="true" {...stylex.props(s.list)}>
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <li key={index} {...stylex.props(s.row)}>
            <span {...stylex.props(s.skeleton, s.placeholderAction)} />
            <span {...stylex.props(s.open)}>
              <span {...stylex.props(s.skeleton)} />
              <span {...stylex.props(s.meta, s.skeleton)} />
            </span>
            <span {...stylex.props(s.skeleton, s.placeholderAction)} />
          </li>
        ))}
      </ul>
    </div>
  );
}

function LoadingShell() {
  return (
    <div {...stylex.props(s.root)}>
      <div {...stylex.props(s.content)}>
        <header {...stylex.props(s.header)}>
          <h1 {...stylex.props(s.title)}>{t("projects.title")}</h1>
          <span aria-hidden="true" {...stylex.props(s.search)} />
          <span
            aria-hidden="true"
            {...stylex.props(s.skeleton, s.placeholderAction)}
          />
        </header>
        <div aria-hidden="true" {...stylex.props(s.bar)}>
          <span {...stylex.props(s.skeleton)} />
        </div>
        <SkeletonRows />
      </div>
    </div>
  );
}

function ProjectTrash({
  workspaceId,
  close,
  onRestored,
}: {
  workspaceId: string;
  close: () => void;
  onRestored: (name: string) => void;
}) {
  const { data, error, mutate } = useSWR(
    ["project-trash", workspaceId],
    () => listProjectTrash(workspaceId),
    { dedupingInterval: 0 },
  );
  const [busy, setBusy] = React.useState(false);
  const [failed, setFailed] = React.useState(false);

  async function restore(id: string, name: string) {
    setBusy(true);
    setFailed(false);
    try {
      await restoreProjectFromTrash(workspaceId, id);
      await mutate(undefined, { revalidate: false });
      onRestored(name);
    } catch {
      setFailed(true);
      void mutate();
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent size="compact" closeLabel={t("projects.cancel")}>
        <DialogHeader>
          <DialogTitle>{t("projects.trash")}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {failed && <p role="alert">{t("projects.actionFailed")}</p>}
          {error ? (
            <Notice
              tone={data ? "neutral" : "danger"}
              variant="inline"
              action={
                <Button
                  size="xs"
                  variant="secondary"
                  onClick={() => void mutate()}
                >
                  {t("projects.tryAgain")}
                </Button>
              }
            >
              {t(data ? "projects.refreshFailed" : "projects.loadFailed")}
            </Notice>
          ) : null}
          {!data ? (
            error ? null : (
              <p role="status">{t("projects.loading")}</p>
            )
          ) : data.projects.length === 0 ? (
            <p>{t("projects.trash.empty")}</p>
          ) : (
            <ul {...stylex.props(s.list)}>
              {data.projects.map((project) => (
                <li key={project.id} {...stylex.props(s.row)}>
                  <Trash2 size={15} aria-hidden="true" />
                  <span {...stylex.props(s.name)} title={project.name}>
                    {project.name}
                  </span>
                  <Button
                    variant="secondary"
                    disabled={busy}
                    onClick={() => void restore(project.id, project.name)}
                  >
                    {t("projects.trash.restore")}
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
