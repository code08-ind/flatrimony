/**
 * Calls the admin API through this site's /api/v1/admin (the server adds the staff member's session
 * from its HttpOnly cookies; lib/server/proxy.ts). Nothing personal goes in a URL.
 */
export interface ApiResponse<T = unknown> {
  status: number;
  body: T;
}

export class NetworkError extends Error {
  constructor() {
    super('network');
    this.name = 'NetworkError';
  }
}

export async function adminApi<T = unknown>(
  path: string,
  { method = 'GET', body }: { method?: 'GET' | 'POST' | 'PUT'; body?: unknown } = {},
): Promise<ApiResponse<T>> {
  let res: Response;
  try {
    res = await fetch(`/api/v1/admin${path}`, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    throw new NetworkError();
  }
  const text = await res.text();
  let parsed: unknown = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  return { status: res.status, body: parsed as T };
}

/** The problem's title (RFC 9457), for an error line next to the form. */
export function problemTitle(body: unknown, fallback = 'That did not work. Try again.'): string {
  if (body && typeof body === 'object') {
    const b = body as { title?: unknown; detail?: unknown };
    if (typeof b.detail === 'string') return b.detail;
    if (typeof b.title === 'string') return b.title;
  }
  return fallback;
}
