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
import { t } from "@/lib/i18n";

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
          ? t("canvas.convertSchema.warn.nullable", {
              fields: changes.optionalNullableFields.join(", "),
            })
          : "",
        changes.defaultedAdditionalProperties
          ? t("canvas.convertSchema.warn.additional")
          : "",
        changes.droppedSchemaDialect
          ? t("canvas.convertSchema.warn.dialect")
          : "",
        changes.droppedFieldTitles.length
          ? t("canvas.convertSchema.warn.titles", {
              fields: changes.droppedFieldTitles.join(", "),
            })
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
          <DialogTitle>{t("canvas.convertSchema.title")}</DialogTitle>
          <DialogDescription>
            {t("canvas.convertSchema.description")}
          </DialogDescription>
        </DialogHeader>
        <DialogBody>
          <div className="grafy-dialog-stack">
            {!plan && !error ? (
              <Notice tone="neutral">
                {t("canvas.convertSchema.loading")}
              </Notice>
            ) : null}
            {error ? <Notice tone="danger">{error}</Notice> : null}
            {problems.length ? (
              <Notice tone="danger">
                <div>{t("canvas.convertSchema.resolve")}</div>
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
                  <strong>{t("canvas.convertSchema.fields")}</strong>
                  {plan.config.fields.length ? (
                    <ul>
                      {plan.config.fields.map((field) => (
                        <li key={field.id}>
                          {field.name}
                          {field.required
                            ? ` ${t("canvas.convertSchema.required")}`
                            : ""}
                        </li>
                      ))}
                    </ul>
                  ) : (
                    <div>{t("canvas.convertSchema.noFields")}</div>
                  )}
                </div>
                {plan.children.length ? (
                  <div>
                    <strong>{t("canvas.convertSchema.children")}</strong>
                    <ul>
                      {plan.children.map((child) => (
                        <li key={child.fieldId}>{child.fieldName}</li>
                      ))}
                    </ul>
                  </div>
                ) : null}
                <div>
                  <strong>{t("canvas.convertSchema.connections")}</strong>
                  {outgoing.length ? (
                    <ul>
                      {outgoing.map((connection, index) => (
                        <li key={index}>{connection}</li>
                      ))}
                    </ul>
                  ) : (
                    <div>{t("canvas.convertSchema.noConnections")}</div>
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
                {t("canvas.convertSchema.cancel")}
              </Button>
              <Button
                size="sm"
                variant="primary"
                disabled={!plan || problems.length > 0 || converting}
                onClick={onConvert}
              >
                {converting
                  ? t("canvas.convertSchema.converting")
                  : t("canvas.convertSchema.convert")}
              </Button>
            </div>
          </div>
        </DialogBody>
      </DialogContent>
    </Dialog>
  );
}
