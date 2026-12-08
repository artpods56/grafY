"use client";

import * as stylex from "@stylexjs/stylex";
import { Checkbox } from "@/components/ui/checkbox";
import { Select } from "@/components/ui/select";
import { CanvasLabRow } from "@/features/workbench/cell-canvas/CanvasLabPanel";
import { replaceLabQuery } from "@/features/workbench/cell-canvas/CanvasLabProvider";
import {
  cellPortKey,
  type CellCardModel,
} from "@/features/workbench/cell-canvas/cell-model";
import { nodeFixtures, readNodeIds } from "../../fixtures/graphs/canvas-nodes";

const s = stylex.create({
  group: { display: "grid", gap: "8px" },
});

export function cardPortAddress(
  cardId: string,
  port: CellCardModel["ports"][number],
) {
  return `port:${cardId}/${cellPortKey(port.direction, port.id)}`;
}

function setNodeVisible(id: string, visible: boolean) {
  replaceLabQuery((query) => {
    const ids = new Set(readNodeIds(query.get("nodes")));
    if (visible) ids.add(id);
    else {
      ids.delete(id);
      if (query.get("sel") === id) query.delete("sel");
      for (const key of ["hot", "hover"]) {
        if (query.get(key)?.startsWith(`port:${id}/`)) query.delete(key);
      }
    }
    query.set(
      "nodes",
      nodeFixtures
        .filter((node) => ids.has(node.id))
        .map((node) => node.id)
        .join(","),
    );
  });
}

export function NodeLabControls({
  cards,
  selectedId,
  hotAddress,
}: {
  cards: readonly CellCardModel[];
  selectedId: string | null;
  hotAddress: string | null;
}) {
  const portsByCard = cards.filter((card) => card.ports.length > 0);
  const highlight = portsByCard.some((card) =>
    card.ports.some((port) => cardPortAddress(card.id, port) === hotAddress),
  )
    ? hotAddress
    : "";
  return (
    <>
      <CanvasLabRow label="Visible nodes">
        <div role="group" aria-label="Visible nodes" {...stylex.props(s.group)}>
          {nodeFixtures.map(({ id, title }) => (
            <Checkbox
              key={id}
              label={title}
              phoneTouch
              checked={cards.some((card) => card.id === id)}
              onCheckedChange={(visible) => setNodeVisible(id, visible)}
            />
          ))}
        </div>
      </CanvasLabRow>
      {cards.length > 0 && (
        <>
          <CanvasLabRow label="Selected node">
            <Select
              aria-label="Selected node"
              size="sm"
              value={selectedId ?? ""}
              options={[
                { value: "", label: "None" },
                ...cards.map((card) => ({
                  value: card.id,
                  label: card.title,
                })),
              ]}
              onValueChange={(value) => {
                replaceLabQuery((query) => {
                  if (value) query.set("sel", value);
                  else query.delete("sel");
                });
              }}
            />
          </CanvasLabRow>
          {portsByCard.length > 0 && (
            <CanvasLabRow label="Highlighted port">
              <Select
                aria-label="Highlighted port"
                size="sm"
                value={highlight ?? ""}
                options={[
                  { value: "", label: "None" },
                  // Each card's ports keep their heading as a row nobody can pick.
                  ...portsByCard.flatMap((card) => [
                    {
                      value: `group:${card.id}`,
                      label: card.title,
                      disabled: true,
                    },
                    ...card.ports.map((port) => {
                      const address = cardPortAddress(card.id, port);
                      return {
                        value: address,
                        label: `${port.name} · ${port.direction}`,
                      };
                    }),
                  ]),
                ]}
                onValueChange={(value) => {
                  replaceLabQuery((query) => {
                    query.delete("hover");
                    if (value) query.set("hot", value);
                    else query.delete("hot");
                  });
                }}
              />
            </CanvasLabRow>
          )}
        </>
      )}
    </>
  );
}
