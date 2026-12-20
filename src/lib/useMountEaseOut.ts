import { useEffect, useRef, useState } from 'react';

/**
 * Animates a normalized progress value from 0 to 1 using cubic ease-out
 * once `ready` becomes true for the current mount lifecycle.
 * Always replays whenever the host component freshly mounts (e.g. login or tab switch).
 */
export function useMountEaseOut(
  ready: boolean,
  durationMs = 700,
  delayMs = 0,
): number {
  const [progress, setProgress] = useState<number>(() => {
    if (
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches &&
      ready
    ) {
      return 1;
    }
    return 0;
  });
  const hasPlayedRef = useRef(false);

  useEffect(() => {
    if (!ready) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (prefersReducedMotion) {
      hasPlayedRef.current = true;
      setProgress(1);
      return;
    }

    if (hasPlayedRef.current) {
      setProgress(1);
      return;
    }

    hasPlayedRef.current = true;
    let rafId = 0;
    let startTime: number | null = null;

    const step = (now: number) => {
      if (startTime === null) startTime = now;
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / Math.max(1, durationMs));
      const eased = 1 - Math.pow(1 - t, 3);
      setProgress(eased);
      if (t < 1) {
        rafId = window.requestAnimationFrame(step);
      }
    };

    const delayTimer = window.setTimeout(() => {
      rafId = window.requestAnimationFrame(step);
    }, Math.max(0, delayMs));

    return () => {
      window.clearTimeout(delayTimer);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [ready, durationMs, delayMs]);

  return progress;
}
