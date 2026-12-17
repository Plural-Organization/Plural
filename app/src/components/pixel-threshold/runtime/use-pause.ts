// Pixel threshold: a runtime helper the template imports. FIXED.
'use client';

import {useEffect, useRef, type RefObject} from 'react';

export function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

export function usePause(target: RefObject<Element | null>, onChange: (running: boolean) => void, {threshold = 0.2} = {}): RefObject<boolean> {
  const running = useRef(false);
  const callback = useRef(onChange);
  useEffect(() => { callback.current = onChange; });

  useEffect(() => {
    const element = target.current;
    if (!element) return;
    let onScreen = false;
    // Out of sight, or behind another window: nobody watches it move (see main.tsx).
    const away = () => document.hidden || document.documentElement.hasAttribute('data-unfocused');
    let hidden = away();
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const sync = () => {
      const next = onScreen && !hidden && !motion.matches;
      if (next === running.current) return;
      running.current = next;
      callback.current(next);
    };
    const io = new IntersectionObserver(entries => { onScreen = entries.some(entry => entry.isIntersecting); sync(); }, {threshold});
    io.observe(element);
    const onVisibility = () => { hidden = away(); sync(); };
    document.addEventListener('visibilitychange', onVisibility);
    const focus = new MutationObserver(onVisibility);
    focus.observe(document.documentElement, {attributes: true, attributeFilter: ['data-unfocused']});
    motion.addEventListener('change', sync);
    return () => {
      io.disconnect();
      focus.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      motion.removeEventListener('change', sync);
      if (running.current) { running.current = false; callback.current(false); }
    };
  }, [target, threshold]);

  return running;
}
