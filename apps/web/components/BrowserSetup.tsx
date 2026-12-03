'use client';
import { config } from 'zod';

// Zod compiles schemas with `new Function` when eval is allowed, and probes for it once; under the
// nonce-based CSP (no 'unsafe-eval') that probe is reported as a policy violation. Interpreted
// parsing is plenty for the browser's few small payloads. Runs when the client bundle loads, before
// any parse.
config({ jitless: true });

export function BrowserSetup() {
  return null;
}
