'use client';

import { useEffect } from 'react';
import { startBrowserReports, type BrowserReporting } from '@flatrimony/error-reporting/browser';

/** Starts the page's error reports; without a DSN it does nothing and downloads nothing. */
export function ErrorReports({ options }: { options: BrowserReporting | undefined }) {
  useEffect(() => startBrowserReports('admin', options), [options]);
  return null;
}
