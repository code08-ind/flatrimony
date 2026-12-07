import { config } from 'zod';

/**
 * In a browser, Zod parses without compiling (`jitless`). Zod would otherwise probe whether it may
 * compile schemas with `new Function`; under the web app's nonce-based CSP (no 'unsafe-eval') that
 * probe is reported as a policy violation even though Zod catches it (T6.6). It runs when this
 * package loads, before any schema below is created: index.ts imports this module first.
 * Servers and the Android app keep the compiled fast path.
 */
if (typeof document !== 'undefined') config({ jitless: true });
