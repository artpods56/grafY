import { t } from "@/lib/i18n";

export function imageFailure(status: number): string {
  if (status === 503 || status === 501) return t("area.image.unavailable");
  if (status === 401 || status === 403 || status === 404)
    return t("area.image.denied");
  if (status === 415 || status === 422) return t("area.image.unsupported");
  return t("area.image.loadFailed");
}
