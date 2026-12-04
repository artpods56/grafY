"use client";

import { useSearchParams } from "next/navigation";

import {
  createHistoryParamWriter,
  hrefWithParams,
  type HistoryParamEnvironment,
  type HistoryParamWriter,
} from "@/lib/url/history-param";

import {
  PROVIDER_PARAM,
  SETTINGS_PARAM,
  parseSettingsSection,
  type SettingsSectionId,
} from "./settings-sections";

export interface SettingsRouteActions {
  /** Opens Settings at `section` (push), or switches to it when open (replace). */
  open(section?: SettingsSectionId, options?: { provider?: string }): void;
  /** Switches section; a `replace`, so Back closes Settings from either level. */
  select(section: SettingsSectionId): void;
  /** Closes Settings: back over the entry Settings pushed, else a replace. */
  close(): void;
  /** Opens Settings at General when closed, closes it when open (⌘,). */
  toggle(): void;
  /**
   * Reads the one-shot `?provider=` and removes it by `replace`, so a reload
   * or Back does not reopen "Add key" (§2.3).
   */
  consumeProvider(): string | null;
}

/**
 * The actions over one writer and one window. Every opener on the page (rail,
 * header, switcher, overlay) shares a writer, so the overlay's ✕ goes back
 * over the entry the rail's ⚙ pushed instead of leaving a stray one.
 */
export function createSettingsRouteActions(
  writer: HistoryParamWriter,
  environment: Pick<HistoryParamEnvironment, "location" | "history">,
): SettingsRouteActions {
  const current = () =>
    parseSettingsSection(
      new URL(environment.location.href).searchParams.get(SETTINGS_PARAM),
    );
  const actions: SettingsRouteActions = {
    open(section = "general", options) {
      writer.write(
        section,
        options?.provider ? { [PROVIDER_PARAM]: options.provider } : undefined,
      );
    },
    select(section) {
      writer.write(section);
    },
    close() {
      writer.write(null, { [PROVIDER_PARAM]: null });
    },
    toggle() {
      if (current()) actions.close();
      else actions.open("general");
    },
    consumeProvider() {
      const href = environment.location.href;
      const provider = new URL(href).searchParams.get(PROVIDER_PARAM);
      if (!provider) return null;
      environment.history.replaceState(
        null,
        "",
        hrefWithParams(href, { [PROVIDER_PARAM]: null }),
      );
      return provider;
    },
  };
  return actions;
}

let sharedActions: SettingsRouteActions | null = null;

function settingsRouteActions(): SettingsRouteActions {
  sharedActions ??= createSettingsRouteActions(
    createHistoryParamWriter(SETTINGS_PARAM),
    window,
  );
  return sharedActions;
}

const stableActions: SettingsRouteActions = {
  open: (next, options) => settingsRouteActions().open(next, options),
  select: (next) => settingsRouteActions().select(next),
  close: () => settingsRouteActions().close(),
  toggle: () => settingsRouteActions().toggle(),
  consumeProvider: () => settingsRouteActions().consumeProvider(),
};

/**
 * The openers alone, for a caller that does not read the open section (the
 * rail's ⚙, the header, ⌘,). Stable across renders, and free of
 * `useSearchParams`, so it needs no Suspense boundary.
 */
export function useSettingsRouteActions(): SettingsRouteActions {
  return stableActions;
}

export interface SettingsRoute extends SettingsRouteActions {
  /** The open section, or null while Settings is closed. */
  section: SettingsSectionId | null;
}

/**
 * The owner of `?settings=` (and the one-shot `?provider=`), §2.3: opening
 * pushes one entry, switching section replaces it, closing goes back over it
 * (or replaces, on a page loaded with Settings already open). An unknown value
 * reads as `general`.
 */
export function useSettingsRoute(): SettingsRoute {
  // Null outside the App Router, whatever the type says: Settings closed.
  const searchParams: URLSearchParams | null = useSearchParams();
  const section = parseSettingsSection(
    searchParams?.get(SETTINGS_PARAM) ?? null,
  );
  return { section, ...stableActions };
}
