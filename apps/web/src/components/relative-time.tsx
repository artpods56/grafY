"use client";

import { useRelativeClock } from "@/hooks/use-relative-clock";
import { formatCompactAge, formatDateTime, formatRelative } from "@/lib/i18n";

export function RelativeTime({
  dateTime,
  compact = false,
}: {
  dateTime: string;
  compact?: boolean;
}) {
  const now = useRelativeClock();
  const format = compact ? formatCompactAge : formatRelative;
  return (
    <time
      dateTime={dateTime}
      title={now ? formatDateTime(dateTime) : undefined}
    >
      {now ? format(dateTime, now) : null}
    </time>
  );
}
