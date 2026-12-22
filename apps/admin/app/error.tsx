'use client';

import { useEffect } from 'react';
import { reportBrowserError } from '@flatrimony/error-reporting/browser';

/** A page that failed while rendering: say so, offer another try, and report it. */
export default function ErrorPage({ error, reset }: { error: Error; reset: () => void }) {
  useEffect(() => reportBrowserError(error), [error]);
  return (
    <main className="status-page">
      <div className="empty">
        <h1 className="empty-title">Something went wrong</h1>
        <p className="muted">
          Try again. If it keeps happening, note what you were doing and tell the founders.
        </p>
        <button type="button" className="primary" onClick={reset}>
          Try again
        </button>
      </div>
    </main>
  );
}
