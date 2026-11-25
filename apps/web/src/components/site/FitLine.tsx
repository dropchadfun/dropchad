"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

/**
 * One line of text that is never cut and never `…`: it starts at
 * `maxPx` and shrinks one px at a time until it fits its box, down to `minPx`. Measured in the
 * browser on every width change, as `FitNumber`.
 */
export function fitFontPx(fits: (px: number) => boolean, maxPx: number, minPx: number): number {
  for (let px = maxPx; px > minPx; px -= 1) if (fits(px)) return px;
  return minPx;
}

export function FitLine({
  text,
  maxPx,
  minPx,
  className,
}: {
  text: string;
  maxPx: number;
  minPx: number;
  className?: string;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const [px, setPx] = useState(maxPx);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el === null) return;
    const measure = () => {
      const next = fitFontPx(
        (size) => {
          el.style.fontSize = `${String(size)}px`;
          return el.scrollWidth <= el.clientWidth;
        },
        maxPx,
        minPx,
      );
      el.style.fontSize = `${String(next)}px`;
      setPx(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [text, maxPx, minPx]);

  return (
    <span
      ref={ref}
      className={cn(className, "block whitespace-nowrap")}
      style={{ fontSize: `${String(px)}px` }}
    >
      {text}
    </span>
  );
}
