"use client";

import * as React from "react";
import type { NodeFieldOptions } from "@/lib/api/contract";
import { useEffectReducer } from "@/lib/state/use-effect-reducer";
import {
  type FieldOptionsSource,
  cachedFieldOptions,
  loadOptions,
  observeOptions,
} from "./field-option-cache";
import { dependentField, discoveryReducer } from "./dependent-choices";
import type { SchemaField } from "./config-schema";

export const ConfigNoticeContext = React.createContext<
  (toast: { title: string; type: "info" }) => void
>(() => {});

export function useDependentFields(
  fields: readonly SchemaField[],
  config: Readonly<Record<string, unknown>>,
  source: FieldOptionsSource | undefined,
  commit: ((name: string, value: unknown) => void) | undefined,
) {
  const notify = React.useContext(ConfigNoticeContext);
  const [discovery, dispatch] = useEffectReducer(
    discoveryReducer,
    { listings: new Map() },
    ({ field }) => {
      if (!commit) return;
      commit(field.name, field.defaultValue);
      const label = field.enumLabels?.[String(field.defaultValue)] ?? "Default";
      notify({
        title: `${field.title} reset to ${label}. The new selection doesn’t support the previous value.`,
        type: "info",
      });
    },
    { flush: "sync" },
  );
  const scope = source?.scope;
  const sources = [
    ...new Set(
      fields.flatMap((field) =>
        field.enumFromOption ? [field.enumFromOption.field] : [],
      ),
    ),
  ];
  // Subscribe only while an editor shows a dependent field. Reuse its
  // catalogue for each local selection, including edits still being saved.
  const names = JSON.stringify(sources);
  const current = React.useEffectEvent(() => ({ source, sources }));
  const listen = React.useEffectEvent(
    (name: string, key: string, result?: NodeFieldOptions) => {
      if (key !== `${scope}:${name}`) return;
      dispatch({ kind: "listed", key, source: name, result, config, fields });
    },
  );
  React.useEffect(() => {
    const { source: provider, sources: active } = current();
    if (!scope || !provider || active.length === 0) return;
    const unsubscribe = active.map((name) => {
      const key = `${scope}:${name}`;
      const stop = observeOptions(key, (result) => listen(name, key, result));
      const cached = cachedFieldOptions(key);
      if (cached) listen(name, key, cached);
      else
        void loadOptions(key, (all) => provider.list(name, all), true, false);
      return stop;
    });
    return () => {
      for (const stop of unsubscribe) stop();
      dispatch({ kind: "clear" });
    };
  }, [scope, names, dispatch]);

  function resolve(field: SchemaField) {
    const name = field.enumFromOption?.field;
    if (!name) return field;
    const value =
      config[name] ?? fields.find((item) => item.name === name)?.defaultValue;
    return dependentField(
      field,
      config[field.name],
      value,
      discovery.listings.get(`${scope}:${name}`),
    );
  }

  function change(name: string, value: unknown) {
    commit?.(name, value);
    if (!source || !sources.includes(name)) return;
    const previous =
      config[name] ?? fields.find((field) => field.name === name)?.defaultValue;
    if (previous === value) return;
    const overrides = new Map<string, unknown>();
    for (const field of fields) {
      if (field.enumFromOption?.field === name)
        overrides.set(field.name, config[field.name]);
    }
    const key = `${scope}:${name}`;
    const retry =
      discovery.listings.has(key) &&
      discovery.listings.get(key)?.status !== "ok";
    dispatch({
      kind: "edit",
      fields,
      retry,
      selection: { key, value, overrides },
    });
    if (retry)
      void loadOptions(key, (all) => source.list(name, all), true, false);
  }
  return { resolve, change };
}
