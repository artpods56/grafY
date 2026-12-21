/**
 * The folders whose visible strings come only from the message catalog
 * (`src/lib/i18n`). Each entry is a glob relative to `apps/web`, in ESLint's
 * `files` syntax (`src/features/workbench/shell/layout/**`).
 *
 * Two guards read this one list, so a folder joins both at once:
 * - `eslint.config.mjs` adds a `react/jsx-no-literals` block for it;
 * - `src/lib/i18n/shell-strings.test.ts` fails on a JSX text node, or an
 *   `aria-label`, `title`, `placeholder` or `label` string literal, in it.
 *
 * Each slice appends the folders it migrates. On a rebase conflict, keep the
 * union of both lists.
 *
 * @type {readonly string[]}
 */
export const SHELL_STRING_FOLDERS = [
  "src/features/workbench/shell/commands/**",
  "src/features/workbench/shell/toolbar/**",
  "src/features/workbench/shell/canvas-menu/**",
  "src/features/workbench/shell/project-bar/**",
  "src/features/workbench/shell/dialogs/**",
  "src/features/workbench/shell/layout/**",
  "src/features/workbench/shell/activity-bar/**",
  "src/features/workbench/shell/panels/**",
  "src/features/workbench/shell/notices/**",
  "src/features/workbench/shell/compact/**",
  "src/features/workbench/shell/presence/**",
  "src/features/workbench/shell/run/**",
  "src/features/workbench/shell/review/**",
  "src/features/workbench/shell/library-page/**",
  "src/features/workspaces/AccountMenu.tsx",
  "src/features/workspaces/HelpMenu.tsx",
  "src/features/workspaces/FeedbackControl.tsx",
  "src/features/workspaces/settings-overlay/**",
  "src/features/workspaces/WorkspaceRail.tsx",
  "src/features/workspaces/WorkspaceSwitcher.tsx",
  "src/features/workspaces/AppHeader.tsx",
  "src/features/workspaces/AppTabBar.tsx",
  "src/features/workspaces/ProjectRowMenu.tsx",
  "src/features/workspaces/project-action-dialogs.tsx",
  "src/features/graphs/WorkspaceGraphBrowser.tsx",
  "src/features/graphs/GraphViewToggle.tsx",
  "src/features/auth/AuthSessionBoundary.tsx",
  "src/features/workbench/config-ui/NodeSelector.tsx",
  "src/features/workbench/config-ui/node-selector/NodeSourceBar.tsx",
  "src/features/workbench/artifacts/geo-map/style-controls.tsx",
  "src/features/workbench/shell/CanvasCleanupPopover.tsx",
  "src/features/workbench/shell/stage/PlaceLookupSetupPopover.tsx",
  "src/features/feedback/FeedbackInbox.tsx",
  "src/features/feedback/FeedbackPicker.tsx",
  "src/features/credentials/CredentialForm.tsx",
  "src/features/workspaces/WorkspaceCredentials.tsx",
  "src/features/workspaces/WorkspaceMembersDialog.tsx",
  "src/features/workbench/shell/stage/SplitChooserPane.tsx",
  "src/features/workbench/artifacts/side-panel/LibraryPanel.tsx",
  "src/features/workbench/artifacts/side-panel/LibraryArtifactTile.tsx",
  "src/features/workbench/artifacts/presentation/entries/text-entry.tsx",
];
