"use client";

import * as React from "react";
import * as stylex from "@stylexjs/stylex";
import { ChevronDown, Columns2 } from "lucide-react";

import { Button, IconButton } from "@/components/ui/button";
import {
  Menu,
  MenuContent,
  MenuGroup,
  MenuItem,
  MenuLabel,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { phoneTouch } from "@/components/ui/touch-target";
import { t } from "@/lib/i18n";

import type { ReviewCompare } from "./review-view";

const s = stylex.create({
  item: { maxWidth: "48ch", whiteSpace: "normal" },
});

/**
 * Compare ▾ (§7.6, §8.2 Header): the step's earlier outputs, newest first,
 * each "14:02 · you · Model: gpt-4.1-mini → gemma-4" against "Now". Picking
 * one puts it beside the current output; Stop comparing takes it away.
 * Hidden while the step has only the one output.
 */
export function CompareMenu({
  compare,
  compact = false,
  disabled = false,
}: {
  compare: ReviewCompare | undefined;
  compact?: boolean;
  disabled?: boolean;
}) {
  if (!compare || (!compare.available && !compare.on)) return null;
  const now = compare.choices.find((choice) => choice.current) ?? null;
  const earlier = compare.choices.filter((choice) => !choice.current);
  return (
    <Menu>
      <MenuTrigger
        disabled={disabled}
        render={
          compact ? (
            <IconButton
              label={t("review.compareMenu")}
              size="md"
              pressed={compare.on}
              xstyle={phoneTouch.rail}
            />
          ) : (
            <Button
              variant="ghost"
              size="sm"
              pressed={compare.on}
              aria-label={t("review.compareMenu")}
            />
          )
        }
      >
        {compact ? (
          <Columns2 size={18} />
        ) : (
          <>
            {t("review.compare")}
            <ChevronDown size={14} aria-hidden="true" />
          </>
        )}
      </MenuTrigger>
      <MenuContent align="end">
        {now ? (
          <MenuGroup>
            <MenuLabel>{now.label}</MenuLabel>
          </MenuGroup>
        ) : null}
        <MenuRadioGroup value={compare.selectedId ?? ""}>
          {earlier.map((choice) => (
            <MenuRadioItem
              key={choice.id}
              value={choice.id}
              title={choice.details}
              aria-description={choice.details}
              closeOnClick
              onClick={() => compare.pick(choice.id)}
            >
              <span {...stylex.props(s.item)}>{choice.label}</span>
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
        {compare.on ? (
          <>
            <MenuSeparator />
            <MenuItem onClick={() => compare.pick(null)}>
              {t("review.compare.off")}
            </MenuItem>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}
