'use client';

import '@flatrimony/design-tokens/tokens.css';
import './globals.css';
import ErrorPage from './error';

/** The last resort: the layout itself failed, so this replaces the whole document. */
export default function GlobalError(props: { error: Error; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <ErrorPage {...props} />
      </body>
    </html>
  );
}
