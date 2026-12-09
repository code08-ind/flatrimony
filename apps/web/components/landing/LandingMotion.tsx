'use client';

import { useEffect } from 'react';

/**
 * Scroll-in animations for the landing page: marks the page as animated (so without JavaScript
 * everything simply shows), then reveals each `[data-reveal]` element as it scrolls into view.
 * Nothing moves for people who ask their system for reduced motion (landing.css).
 */
export function LandingMotion() {
  useEffect(() => {
    const root = document.querySelector<HTMLElement>('.landing');
    if (!root || !('IntersectionObserver' in window)) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    root.classList.add('lp-motion');
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries)
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
      },
      { rootMargin: '0px 0px -10% 0px', threshold: 0.12 },
    );
    root.querySelectorAll('[data-reveal]').forEach((el) => observer.observe(el));
    return () => observer.disconnect();
  }, []);
  return null;
}
