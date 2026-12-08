"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowRight,
  Plus,
  Search,
  Share2,
  Users,
  Workflow,
} from "lucide-react";
import { useRouter } from "next/navigation";

import { BrandLoader } from "@/components/brand";
import { Button } from "@/components/ui/button";
import { Field, TextInput } from "@/components/ui/field";
import { Notice } from "@/components/ui/notice";
import { phoneTouch } from "@/components/ui/touch-target";
import { useAuthSession } from "@/features/auth/AuthSessionBoundary";
import { useWorkspaces } from "@/hooks/use-api";
import { createWorkspace, type Workspace } from "@/lib/api";
import { ApiError } from "@/lib/api/client";
import { t } from "@/lib/i18n";
import { tokens } from "@/lib/stylex/tokens.stylex";

import {
  useOptionalWorkspaceContext,
  workspaceSelectorLabel,
} from "../workspace-context";
import { workspaceProjectsPath } from "./settings-sections";

const styles = stylex.create({
  root: {
    display: "grid",
    alignContent: "start",
    gap: "16px",
  },
  actions: {
    display: "flex",
    alignItems: "center",
    flexWrap: {
      default: "nowrap",
      "@media (max-width: 720px)": "wrap",
    },
    gap: "10px",
    minWidth: 0,
    width: {
      default: "auto",
      "@media (max-width: 720px)": "100%",
    },
  },
  actionItem: {
    flexShrink: 0,
    whiteSpace: "nowrap",
    minWidth: { default: "auto", "@media (max-width: 620px)": 0 },
    flexGrow: { default: 0, "@media (max-width: 620px)": 1 },
    flexBasis: {
      default: "auto",
      "@media (max-width: 620px)": "calc(50% - 5px)",
    },
  },
  search: {
    height: { default: "32px", "@media (max-width: 620px)": "44px" },
    width: {
      default: "260px",
      "@media (max-width: 720px)": "100%",
    },
    minWidth: { default: "180px", "@media (max-width: 720px)": "0" },
    flexGrow: { default: 0, "@media (max-width: 720px)": 1 },
    flexShrink: 1,
    flexBasis: { default: "auto", "@media (max-width: 720px)": "100%" },
    display: "flex",
    alignItems: "center",
    gap: "8px",
    paddingInline: "10px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: {
      default: tokens.colorBorder,
      ":focus-within": tokens.colorAccentBorder,
    },
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorBg,
    color: tokens.colorSubtle,
  },
  searchInput: {
    width: "100%",
    minWidth: 0,
    borderWidth: 0,
    outline: "0",
    backgroundColor: "transparent",
    color: tokens.colorText,
    fontFamily: "inherit",
    fontSize: tokens.fontSizeMd,
    "::placeholder": {
      color: tokens.colorSubtle,
    },
  },

  intro: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
    lineHeight: 1.5,
  },

  panelCard: {
    display: "grid",
    gap: "12px",
    padding: "16px",
    backgroundColor: tokens.colorSurface,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
  },
  createForm: {
    display: "flex",
    alignItems: {
      default: "end",
      "@media (max-width: 860px)": "stretch",
    },
    flexWrap: "wrap",
    gap: "12px",
    flexDirection: {
      default: "row",
      "@media (max-width: 860px)": "column",
    },
  },
  createField: {
    flex: "1 1 240px",
  },
  joinText: {
    margin: 0,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
    lineHeight: 1.5,
  },

  section: {
    backgroundColor: tokens.colorSurface,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    overflow: "hidden",
  },
  sectionHeading: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "16px",
    padding: "12px 16px",
    borderBottomWidth: "1px",
    borderBottomStyle: "solid",
    borderBottomColor: tokens.colorDivider,
    backgroundColor: tokens.colorSurface,
  },
  sectionTitle: {
    margin: 0,
    color: tokens.colorTextEmphasis,
    fontSize: "14px",
    fontWeight: 600,
    letterSpacing: "-0.01em",
  },
  sectionMeta: {
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    fontVariantNumeric: "tabular-nums",
  },
  list: {
    display: "grid",
  },
  row: {
    display: "grid",
    gridTemplateColumns: {
      default: "30px minmax(0, 1fr) auto 16px",
      "@media (max-width: 860px)": "30px minmax(0, 1fr) 16px",
    },
    alignItems: "center",
    gap: "12px",
    padding: "12px 16px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: {
      default: tokens.colorDivider,
      ":first-child": "transparent",
    },
    color: "inherit",
    transitionProperty: "background-color",
    transitionDuration: {
      default: "120ms",
      "@media (prefers-reduced-motion: reduce)": "0ms",
    },
    minHeight: {
      default: "56px",
      "@media (max-width: 620px)": "64px",
    },
    backgroundColor: {
      default: "transparent",
      ":hover:not(:disabled)": tokens.colorHover,
      ":focus-visible": tokens.colorHover,
    },
    outline: {
      default: "none",
      ":focus-visible": `2px solid ${tokens.colorAccentBorder}`,
    },
    outlineOffset: "-2px",
  },
  rowIcon: {
    width: "30px",
    height: "30px",
    display: "grid",
    placeItems: "center",
    borderRadius: tokens.radiusMd,
    backgroundColor: tokens.colorSurfaceRaised,
    color: tokens.colorMuted,
  },
  rowCopy: {
    display: "grid",
    gap: "2px",
    minWidth: 0,
  },
  rowName: {
    color: tokens.colorTextEmphasis,
    fontSize: "13.5px",
    fontWeight: 550,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
  },
  rowHint: {
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeSm,
  },
  rowOpen: {
    padding: "4px 10px",
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusSm,
    backgroundColor: tokens.colorBg,
    color: tokens.colorText,
    fontSize: tokens.fontSizeSm,
    fontWeight: 500,
    display: {
      default: "inline-flex",
      "@media (max-width: 860px)": "none",
    },
  },
  loading: {
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
    gap: "12px",
    minHeight: "180px",
    color: tokens.colorSubtle,
    fontSize: tokens.fontSizeMd,
  },
  empty: {
    display: "grid",
    justifyItems: "start",
    gap: "12px",
    padding: "24px",
    backgroundColor: tokens.colorSurface,
    borderWidth: "1px",
    borderStyle: "solid",
    borderColor: tokens.colorBorder,
    borderRadius: tokens.radiusLg,
    color: tokens.colorMuted,
    fontSize: tokens.fontSizeMd,
  },
  rowButton: {
    width: "100%",
    borderWidth: 0,
    borderStyle: "none",
    cursor: "pointer",
    textAlign: "start",
    fontFamily: "inherit",
  },
});

export function slugFromName(name: string): string {
  const slug = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
  return slug || "shared-workspace";
}

function WorkspaceRow({
  workspace,
  current,
  onOpen,
}: {
  workspace: Workspace;
  current: boolean;
  onOpen: (workspace: Workspace) => void;
}) {
  const name = workspaceSelectorLabel(workspace);
  return (
    <button
      type="button"
      {...stylex.props(styles.row, styles.rowButton)}
      aria-label={t("settings.teams.open", { workspace: name })}
      aria-current={current ? "true" : undefined}
      onClick={() => onOpen(workspace)}
    >
      <span {...stylex.props(styles.rowIcon)} aria-hidden="true">
        {workspace.kind === "personal" ? (
          <Workflow size={15} />
        ) : (
          <Users size={15} />
        )}
      </span>
      <span {...stylex.props(styles.rowCopy)}>
        <strong {...stylex.props(styles.rowName)}>{name}</strong>
        <small {...stylex.props(styles.rowHint)}>
          {workspace.kind === "personal"
            ? t("settings.teams.personalHint")
            : t("settings.teams.sharedHint")}
        </small>
      </span>
      {current ? (
        <span {...stylex.props(styles.rowOpen)}>
          {t("settings.teams.current")}
        </span>
      ) : (
        <span />
      )}
      <ArrowRight size={15} aria-hidden="true" />
    </button>
  );
}

function WorkspaceGroup({
  title,
  workspaces,
  currentId,
  onOpen,
}: {
  title: string;
  workspaces: readonly Workspace[];
  currentId: string | undefined;
  onOpen: (workspace: Workspace) => void;
}) {
  if (workspaces.length === 0) return null;
  return (
    <section {...stylex.props(styles.section)} aria-label={title}>
      <div {...stylex.props(styles.sectionHeading)}>
        <h3 {...stylex.props(styles.sectionTitle)}>{title}</h3>
      </div>
      <div {...stylex.props(styles.list)}>
        {workspaces.map((workspace) => (
          <WorkspaceRow
            key={workspace.id}
            workspace={workspace}
            current={workspace.id === currentId}
            onOpen={onOpen}
          />
        ))}
      </div>
    </section>
  );
}

/**
 * Settings › Teams (W6): create a team, how to join one, and every Workspace
 * this account can open. It was the body of `/workspaces`, which still renders
 * it when no Workspace resolves, outside any Workspace route (so the current
 * Workspace is optional here).
 */
export function TeamsSection() {
  const router = useRouter();
  const { session } = useAuthSession();
  const currentId = useOptionalWorkspaceContext()?.workspace.id;
  const { data: workspaces, error, mutate } = useWorkspaces(session.user_id);
  const [query, setQuery] = React.useState("");
  const [name, setName] = React.useState("");
  const [createOpen, setCreateOpen] = React.useState(false);
  const [joinOpen, setJoinOpen] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const [message, setMessage] = React.useState<string | null>(null);

  const openWorkspace = (workspace: Workspace) => {
    router.push(workspaceProjectsPath(workspace.slug));
  };

  const submit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const normalizedName = name.trim();
    if (!normalizedName) return;
    setBusy(true);
    setMessage(null);
    try {
      const workspace = await createWorkspace({
        name: normalizedName,
        slug: slugFromName(normalizedName),
      });
      await mutate(
        (current) => (current ? [...current, workspace] : [workspace]),
        { revalidate: false },
      );
      setName("");
      setCreateOpen(false);
      openWorkspace(workspace);
    } catch (caught) {
      setMessage(
        caught instanceof ApiError && caught.status === 409
          ? t("settings.teams.exists")
          : t("settings.teams.createFailed"),
      );
    } finally {
      setBusy(false);
    }
  };

  const normalizedQuery = query.trim().toLowerCase();
  const filtered = React.useMemo(
    () =>
      [...(workspaces ?? [])]
        .filter((workspace) =>
          workspaceSelectorLabel(workspace)
            .toLowerCase()
            .includes(normalizedQuery),
        )
        .sort((left, right) =>
          workspaceSelectorLabel(left).localeCompare(
            workspaceSelectorLabel(right),
          ),
        ),
    [normalizedQuery, workspaces],
  );
  const personal = filtered.filter(
    (workspace) => workspace.kind === "personal",
  );
  const teams = filtered.filter((workspace) => workspace.kind === "shared");

  return (
    <div {...stylex.props(styles.root)}>
      <p {...stylex.props(styles.intro)}>{t("settings.teams.intro")}</p>
      <div {...stylex.props(styles.actions)}>
        <label {...stylex.props(styles.search)}>
          <Search size={14} aria-hidden="true" />
          <input
            {...stylex.props(styles.searchInput)}
            type="search"
            value={query}
            onChange={(event) => setQuery(event.currentTarget.value)}
            placeholder={t("settings.teams.search")}
            aria-label={t("settings.teams.search")}
          />
        </label>
        <Button
          variant="primary"
          size="md"
          xstyle={[phoneTouch.on, styles.actionItem]}
          onClick={() => {
            setCreateOpen((current) => !current);
            setJoinOpen(false);
          }}
        >
          <Plus size={14} aria-hidden="true" /> {t("settings.teams.create")}
        </Button>
        <Button
          variant="secondary"
          size="md"
          xstyle={[phoneTouch.on, styles.actionItem]}
          onClick={() => {
            setJoinOpen((current) => !current);
            setCreateOpen(false);
          }}
        >
          <Share2 size={14} aria-hidden="true" /> {t("settings.teams.join")}
        </Button>
      </div>

      {createOpen ? (
        <div {...stylex.props(styles.panelCard)}>
          <form
            {...stylex.props(styles.createForm)}
            onSubmit={(event) => void submit(event)}
          >
            <Field label={t("settings.teams.name")} xstyle={styles.createField}>
              <TextInput
                value={name}
                onChange={(event) => setName(event.currentTarget.value)}
                placeholder={t("settings.teams.namePlaceholder")}
                autoFocus
                xstyle={phoneTouch.on}
              />
            </Field>
            <Button
              type="submit"
              variant="primary"
              size="md"
              xstyle={phoneTouch.on}
              disabled={busy || name.trim() === ""}
            >
              {busy ? t("settings.teams.creating") : t("settings.teams.create")}
            </Button>
          </form>
          {message ? (
            <Notice tone="danger" variant="inline">
              {message}
            </Notice>
          ) : null}
        </div>
      ) : null}

      {joinOpen ? (
        <div
          {...stylex.props(styles.panelCard)}
          role="region"
          aria-label={t("settings.teams.join")}
        >
          <p {...stylex.props(styles.joinText)}>
            {t("settings.teams.joinHelp")}
          </p>
        </div>
      ) : null}

      {error ? (
        <Notice
          tone="danger"
          action={
            <Button variant="secondary" size="xs" onClick={() => void mutate()}>
              {t("settings.teams.retry")}
            </Button>
          }
        >
          {t("settings.teams.loadFailed")}
        </Notice>
      ) : !workspaces ? (
        <div {...stylex.props(styles.section, styles.loading)}>
          <BrandLoader size={36} label={t("settings.teams.loading")} />
          <span>{t("settings.teams.loading")}</span>
        </div>
      ) : filtered.length === 0 ? (
        <div {...stylex.props(styles.empty)}>
          <p>
            {normalizedQuery
              ? t("settings.teams.noMatch", { query: query.trim() })
              : t("settings.teams.empty")}
          </p>
          {normalizedQuery ? (
            <Button
              variant="secondary"
              size="md"
              xstyle={phoneTouch.on}
              onClick={() => setQuery("")}
            >
              {t("settings.teams.clearSearch")}
            </Button>
          ) : null}
        </div>
      ) : (
        <>
          <WorkspaceGroup
            title={t("settings.teams.personalGroup")}
            workspaces={personal}
            currentId={currentId}
            onOpen={openWorkspace}
          />
          <WorkspaceGroup
            title={t("settings.teams.teamsGroup")}
            workspaces={teams}
            currentId={currentId}
            onOpen={openWorkspace}
          />
        </>
      )}
    </div>
  );
}
