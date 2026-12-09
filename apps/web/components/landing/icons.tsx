/**
 * Line icons for the landing page (W01), drawn inline: the design's icon font comes from a CDN,
 * which the page's CSP does not allow. 24 × 24, stroke in currentColor, hidden from screen readers.
 */
import type { ReactNode } from 'react';

const PATHS: Record<string, ReactNode> = {
  arrowRight: <path d="M5 12h14M13 6l6 6-6 6" />,
  playCircle: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M10 8.5v7l6-3.5z" />
    </>
  ),
  shieldCheck: (
    <>
      <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      <path d="M9 12l2 2 4-4" />
    </>
  ),
  prohibit: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M4.9 4.9l14.2 14.2" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8" r="3.5" />
      <path d="M2.5 20a6.5 6.5 0 0 1 13 0" />
      <path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.5a6.5 6.5 0 0 1 3.5 5.5" />
    </>
  ),
  lightning: <path d="M13 2L4 14h7l-1 8 9-12h-7z" />,
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="10" />
      <path d="M8 12l3 3 5-6" />
    </>
  ),
  check: <path d="M20 6L9 17l-5-5" />,
  moonStars: (
    <>
      <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />
      <path d="M17 3v3M15.5 4.5h3" />
    </>
  ),
  sparkle: (
    <path d="M12 3l2 5.5L19.5 10.5 14 12.5 12 18l-2-5.5L4.5 10.5 10 8.5zM19 3v3M17.5 4.5h3" />
  ),
  chats: (
    <>
      <path d="M21 12a8 8 0 0 1-11.6 7.1L4 20.5l1.4-4.6A8 8 0 1 1 21 12z" />
      <path d="M8.5 12h.01M12 12h.01M15.5 12h.01" />
    </>
  ),
  coffee: (
    <>
      <path d="M4 9h12v5a5 5 0 0 1-5 5H9a5 5 0 0 1-5-5z" />
      <path d="M16 10h1.5a2.5 2.5 0 0 1 0 5H16M8 3v3M12 3v3" />
    </>
  ),
  idBadge: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <circle cx="12" cy="10" r="3" />
      <path d="M7.5 17.5a5 5 0 0 1 9 0M10 3v2h4V3" />
    </>
  ),
  video: (
    <>
      <rect x="2" y="6" width="14" height="12" rx="2" />
      <path d="M16 10l6-3v10l-6-3z" />
    </>
  ),
  rupee: <path d="M6 4h12M6 9h12M9.5 4a5 5 0 0 1 0 10H6l8 7" />,
  train: (
    <>
      <rect x="5" y="3" width="14" height="14" rx="3" />
      <path d="M5 10h14M9 14h.01M15 14h.01M8 17l-2 4M16 17l2 4" />
    </>
  ),
  lockKey: (
    <>
      <rect x="4" y="10" width="16" height="11" rx="2" />
      <path d="M8 10V7a4 4 0 0 1 8 0v3M12 14.5v2.5" />
    </>
  ),
  handshake: (
    <>
      <path d="M2 11l4-4 4 2 2-1.5 4 .5 4 3" />
      <path d="M6 7v6l5 5a1.5 1.5 0 0 0 2-2l-1-1M12 14l2 2a1.5 1.5 0 0 0 2-2l-2-2M14 12l2 2a1.5 1.5 0 0 0 2-2l-3-3M20 10v3" />
    </>
  ),
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 24 }: { name: IconName; size?: number }) {
  return (
    <svg
      className="lp-icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[name]}
    </svg>
  );
}

/** The Flatrimony mark (the design's logo, as in the design system). */
export function Logo({ size = 40 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 96 96" aria-hidden="true" focusable="false">
      <rect width="96" height="96" rx="28" className="lp-logo-bg" />
      <path
        className="lp-logo-house"
        d="M48 17.5c1.2 0 2.3.4 3.2 1.2l26.3 22.4c2.1 1.8.8 5.2-1.9 5.2H74v25.2c0 3.9-3.1 7-7 7H29c-3.9 0-7-3.1-7-7V46.3h-1.6c-2.7 0-4-3.4-1.9-5.2l26.3-22.4c.9-.8 2-1.2 3.2-1.2z"
      />
      <circle cx="41" cy="57" r="9.5" fill="none" className="lp-logo-ring" strokeWidth="5" />
      <circle cx="55" cy="57" r="9.5" fill="none" className="lp-logo-gap" strokeWidth="9" />
      <circle cx="55" cy="57" r="9.5" fill="none" className="lp-logo-ring" strokeWidth="5" />
      <path
        d="M44.86 48.32A9.5 9.5 0 0 1 50.04 54.06"
        fill="none"
        className="lp-logo-gap"
        strokeWidth="9"
      />
      <path
        d="M43.30 47.78A9.5 9.5 0 0 1 50.45 56.01"
        fill="none"
        className="lp-logo-ring"
        strokeWidth="5"
      />
      <path
        className="lp-logo-spark"
        d="M77 13l1.6 4.4L83 19l-4.4 1.6L77 25l-1.6-4.4L71 19l4.4-1.6z"
      />
    </svg>
  );
}
