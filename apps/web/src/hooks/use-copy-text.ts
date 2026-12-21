"use client";

import { useRef, useState } from "react";

/** Ignore a late clipboard response after another copy or a dialog close. */
export function useCopyText(text: string) {
  const request = useRef(0);
  const [result, setResult] = useState<{
    text: string;
    status: "copied" | "failed";
  } | null>(null);

  function reset() {
    request.current++;
    setResult(null);
  }

  async function copy() {
    const attempt = ++request.current;
    setResult(null);
    try {
      await navigator.clipboard.writeText(text);
      if (request.current === attempt) setResult({ text, status: "copied" });
    } catch {
      if (request.current === attempt) setResult({ text, status: "failed" });
    }
  }

  return { copy, reset, status: result?.text === text ? result.status : null };
}
