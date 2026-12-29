"use client";

import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { tokens } from "@/lib/stylex/tokens.stylex";
import { stripPosition, type Camera, type TiffWindow } from "./tiff-window";

/** Keep controls beside a selected area in screen pixels as the scan moves. */
export function TiffFloatingStrip({
  area,
  camera,
  children,
  cancel,
}: {
  area: TiffWindow;
  camera: Camera;
  children: ReactNode;
  cancel: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  useLayoutEffect(() => {
    const el = ref.current!;
    const measure = () =>
      setSize({ width: el.offsetWidth, height: el.offsetHeight });
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  return (
    <div
      ref={ref}
      style={{
        position: "absolute",
        ...stripPosition(area, size, camera),
        zIndex: 4,
        maxWidth: "calc(100% - 16px)",
        background: tokens.colorSurface,
        color: tokens.colorText,
        fontSize: tokens.fontSizeXs,
        padding: 4,
        borderRadius: tokens.radiusSm,
        boxShadow: "0 1px 5px rgb(0 0 0 / 30%)",
      }}
      onPointerDown={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape") cancel();
      }}
      onKeyUp={(e) => e.stopPropagation()}
    >
      {children}
    </div>
  );
}
