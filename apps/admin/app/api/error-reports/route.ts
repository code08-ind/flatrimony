/** The browser's error reports, passed on to Sentry (packages/error-reporting/src/tunnel.ts). */
import { forwardErrorReport } from '@flatrimony/error-reporting/tunnel';
import { webConfig } from '../../../lib/server/config';
import { sameOrigin } from '../../../lib/server/session';

export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  if (!sameOrigin(request.headers.get('origin'), request.headers.get('host')))
    return new Response(null, { status: 403 });
  return forwardErrorReport(request, webConfig().errorReports?.dsn);
}
