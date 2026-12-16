"use client";

import * as React from "react";

import type { PresencePerson } from "./presence-people";
import type { ProjectRoomPresenceStore } from "./presence-store";

/** Everyone else in the Project, kept current from the presence store. */
export function usePresencePeople(
  store: ProjectRoomPresenceStore,
  openGraphId: string | null,
): readonly PresencePerson[] {
  const getSnapshot = React.useCallback(
    () => store.getPeople(openGraphId),
    [openGraphId, store],
  );
  return React.useSyncExternalStore(store.subscribe, getSnapshot, getSnapshot);
}
