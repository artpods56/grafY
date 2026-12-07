"use client";

import * as stylex from "@stylexjs/stylex";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Notice } from "@/components/ui/notice";

import type { SchemaBuilderConversion } from "../../authoring/schema-builder-conversion";

const s = stylex.create({
  actions: { display: "flex", justifyContent: "flex-end", gap: "8px" },
});

export interface ConvertSchemaBuilderDialogProps {
  open: boolean;
  plan: SchemaBuilderConversion | null;
  outgoing: readonly string[];
  blockers: readonly string[];
  error: string | null;
  converting: boolean;
  onClose: () => void;
  onConvert: () => void;
}

export function ConvertSchemaBuilderDialog({
  open,
  plan,
  outgoing,
  blockers,
  error,
  converting,
  onClose,
  onConvert,
}: ConvertSchemaBuilderDialogProps) {
  const changes = plan?.changes;
  const warnings = changes
    ? [
        changes.optionalNullableFields.length
          ? `Optional fields will also accept null: ${changes.optionalNullableFields.join(", ")}.`
          : "",
        changes.defaultedAdditionalProperties
          ? "The builder will explicitly allow extra fields."
          : "",
        changes.droppedSchemaDialect
          ? "The builder will omit the schema dialect ($schema)."
          : "",
        changes.droppedFieldTitles.length
          ? `Field titles will be omitted: ${changes.droppedFieldTitles.join(", ")}.`
          : "",
      ].filter(Boolean)
    : [];
  const problems = [
    ...blockers,
    ...(plan?.blockers.map(({ path, keyword }) => `${path} (${keyword})`) ??
      []),
  ];
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !converting) onClose();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Convert to Schema Builder</DialogTitle>
          <DialogDescription>
            Replace this Answer format card with a Schema Builder at the same
            position.
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="grafy-dialog-stack">
            {!plan && !error ? (
              <Notice tone="neutral">Loading schema…</Notice>
            ) : null}
            {error ? <Notice tone="danger">{error}</Notice> : null}
            {problems.length ? (
              <Notice tone="danger">
                <div>Resolve these before converting.</div>
                <ul>
                  {problems.map((problem) => (
                    <li key={problem}>{problem}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            {plan ? (
              <>
                <div>
                  <strong>Fields</strong>
                  {plan.config.fields.length ? (
                    <ul>
                      {plan.config.fields.map((field) => (
                        <li key={field.id}>
                          {field.name}
                          {field.required ? " (required)" : ""}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div>No fields</div>
                  )}
                </div>
                {plan.children.length ? (
                  <div>
                    <strong>Child schema cards</strong>
                    <ul>
                      {plan.children.map((child) => (
                        <li key={child.fieldId}>{child.fieldName}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <div>
                  <strong>Connections to rewire</strong>
                  {outgoing.length ? (
                    <ul>
                      {outgoing.map((connection, index) => (
                        <li key={index}>{connection}</li>
                      ))}
                    </ul>
                  ) : (
                    <div>No outgoing connections</div>
                  )}
                </div>
              </>
            ) : null}
            {warnings.length ? (
              <Notice tone="warning">
                <ul>
                  {warnings.map((warning) => (
                    <li key={warning}>{warning}</li>
                  ))}
                </ul>
              </Notice>
            ) : null}
            <div {...stylex.props(s.actions)}>
              <Button
                size="sm"
                variant="secondary"
                disabled={converting}
                onClick={onClose}
              >
                Cancel
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!plan || problems.length > 0 || converting}
                onClick={onConvert}
              >
                {converting ? "Converting…" : "Convert"}
              </Button>
            </div>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
