/**
 * /api/v1/<path> → the API, with the session from the HttpOnly cookies (docs/05 §2). The logic
 * lives in lib/server/proxy.ts (unit-tested); this file only adapts it to Next.js.
 */
import { cookies, headers } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { webConfig } from '../../../../lib/server/config';
import {
  precheck,
  problem,
  proxy,
  readCapped,
  type ProxyResult,
} from '../../../../lib/server/proxy';
import { cookieNames, cookieOptions, sessionOver } from '../../../../lib/server/session';

export const dynamic = 'force-dynamic';

function respond(result: ProxyResult, secure: boolean) {
  const names = cookieNames({ secureCookies: secure });
  // A session past its 12 hours ends here, even if a refresh just renewed its tokens.
  if (
    result.session !== 'keep' &&
    result.session !== 'clear' &&
    sessionOver(result.session.accessToken, Date.now())
  )
    result = { ...problem(401, 'auth.unauthenticated', 'Signed out'), session: 'clear' };
  const out = new NextResponse(result.body, { status: result.status, headers: result.headers });
  if (result.session === 'clear') {
    out.cookies.delete(names.access);
    out.cookies.delete(names.refresh);
  } else if (result.session !== 'keep') {
    const options = cookieOptions({ secureCookies: secure });
    out.cookies.set(names.access, result.session.accessToken, options);
    out.cookies.set(names.refresh, result.session.refreshToken, options);
  }
  return out;
}

async function handle(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  const { path } = await ctx.params;
  const h = await headers();
  const config = webConfig();
  const refused = precheck(req.method, path, h);
  if (refused) return respond(refused, config.secureCookies);

  let body: ArrayBuffer | undefined;
  if (req.method !== 'GET' && req.method !== 'DELETE') {
    const read = await readCapped(req.body);
    if (!read)
      return respond(problem(413, 'payload_too_large', 'Request too large'), config.secureCookies);
    body = read;
  }
  const jar = await cookies();
  const names = cookieNames(config);
  const access = jar.get(names.access)?.value;
  if (access && sessionOver(access, Date.now()))
    return respond(
      { ...problem(401, 'auth.unauthenticated', 'Signed out'), session: 'clear' },
      config.secureCookies,
    );
  const result = await proxy(
    {
      method: req.method,
      path,
      search: req.nextUrl.search,
      headers: h,
      body,
      access,
      refresh: jar.get(names.refresh)?.value,
    },
    config,
  );
  return respond(result, config.secureCookies);
}

export { handle as GET, handle as POST, handle as PUT, handle as PATCH, handle as DELETE };
