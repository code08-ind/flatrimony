import { GOOGLE_RETURN } from '../src/auth/googleReturn';

/**
 * Addresses that open the app. The way back from Google is not a page: src/auth/google.ts is
 * waiting for it on the sign-in screen, so the router leaves it alone.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string | null {
  return path.startsWith(GOOGLE_RETURN) ? null : path;
}
