"use client";

import { useEffect, useRef, useState } from "react";

/**
 * A figure part-way through counting: the number scaled by `k` (0 to 1), the
 * words around it kept. "17,000+" at a half is "8,500+". Null when the text
 * holds no number, so the caller leaves it as written.
 */
export function countAt(text: string, k: number): string | null {
  const m = /^(\D*?)(\d[\d,]*(?:\.\d+)?)(.*)$/.exec(text.trim());
  if (!m) return null;
  const to = parseFloat(m[2].replace(/,/g, ""));
  const decimals = (m[2].split(".")[1] ?? "").length;
  const parts = (to * Math.min(1, Math.max(0, k))).toFixed(decimals).split(".");
  if (m[2].includes(",")) parts[0] = parts[0].replace(/\B(?=(\d{3})+$)/g, ",");
  return m[1] + parts.join(".") + m[3];
}

const DURATION = 1600;

/**
 * A figure that counts from zero to its value when it scrolls into view.
 *
 * The page is sent with the real figure, so it reads correctly with no script,
 * and a screen reader is given the real figure throughout. Nothing counts for
 * a visitor who asked for reduced motion.
 */
export function CountUp({ text, delay = 0 }: { text: string; delay?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(text);

  useEffect(() => {
    const el = ref.current;
    if (!el || countAt(text, 0) === null) return;
    if (!("IntersectionObserver" in window) || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    setShown(countAt(text, 0) ?? text);
    let frame = 0;
    const io = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting) return;
        io.disconnect();
        let start: number | null = null;
        const tick = (t: number) => {
          if (start === null) start = t + delay;
          const k = Math.min(1, Math.max(0, (t - start) / DURATION));
          // Ease out: a fast start and a gentle landing.
          setShown(countAt(text, 1 - Math.pow(1 - k, 3)) ?? text);
          if (k < 1) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      },
      { threshold: 0.4 },
    );
    io.observe(el);
    return () => {
      io.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [text, delay]);

  return (
    <span ref={ref} data-count-up>
      <span aria-hidden="true">{shown}</span>
      <span className="sr-only">{text}</span>
    </span>
  );
}
