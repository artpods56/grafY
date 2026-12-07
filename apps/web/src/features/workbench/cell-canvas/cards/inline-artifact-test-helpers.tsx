import { act, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { SWRConfig, unstable_serialize } from "swr";

import {
  cardTextKey,
  cardTextLimit,
} from "../../artifacts/artifact-renderers/card-text";
import type { TextHead } from "../../artifacts/artifact-renderers/text-head";
import type { InlineArtifactProps } from "./inline-artifact-editing";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

export function mountInlineArtifact(
  artifactType: string,
  text: string,
  truncated = false,
) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const props: InlineArtifactProps = {
    artifact: {
      artifact_id: "a1",
      artifact_type: artifactType,
      schema_version: 1,
    },
    workspaceId: "ws",
    cardTitle: "Value",
    selected: true,
    canEditInline: true,
    plateHeight: 140,
  };
  const key = cardTextKey("ws", "a1", cardTextLimit(props.artifact));
  const head: TextHead = { text, truncated };
  const config = {
    provider: () => new Map(),
    revalidateOnMount: false,
    fallback: { [unstable_serialize(key)]: head },
  };
  return {
    host,
    props,
    render: async (child: ReactNode) => {
      await act(async () =>
        root.render(<SWRConfig value={config}>{child}</SWRConfig>),
      );
    },
    unmount: async () => {
      await act(async () => root.unmount());
      host.remove();
    },
  };
}

export function enterText(
  element: HTMLInputElement | HTMLTextAreaElement,
  value: string,
) {
  const proto =
    element instanceof HTMLInputElement
      ? HTMLInputElement.prototype
      : HTMLTextAreaElement.prototype;
  Object.getOwnPropertyDescriptor(proto, "value")?.set?.call(element, value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
}

export function pressKey(
  element: Element,
  key: string,
  options: KeyboardEventInit = {},
) {
  element.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
      ...options,
    }),
  );
}

export function button(host: HTMLElement, label: string): HTMLButtonElement {
  const match = Array.from(host.querySelectorAll("button")).find(
    (item) => item.textContent === label,
  );
  if (!match) throw new Error(`Could not find button ${label}`);
  return match;
}
