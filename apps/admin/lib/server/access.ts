/**
 * Cloudflare Access in front of the admin app (FR-ADM-01; docs/03 §14; T6.3). Access signs in
 * staff with the organisation's identity provider and a second factor, then adds its own signed
 * token (`Cf-Access-Jwt-Assertion`) to every request it lets through. This server checks that
 * token on every request, so the admin app answers nothing that did not come through Access:
 * not the Cloud Run address, not a request with a forged header.
 *
 * Configured by CF_ACCESS_TEAM_DOMAIN (e.g. flatrimony.cloudflareaccess.com) and CF_ACCESS_AUD (the
 * Access application's audience tag, a Terraform output). Outside local development both are
 * required: without them every request is refused (fail closed). Locally they may be left unset.
 */
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export const ACCESS_HEADER = 'cf-access-jwt-assertion';

export interface AccessConfig {
  appEnv: string;
  teamDomain?: string;
  aud?: string;
}

export function accessConfig(env: Record<string, string | undefined> = process.env): AccessConfig {
  return {
    appEnv: env.APP_ENV ?? '',
    ...(env.CF_ACCESS_TEAM_DOMAIN
      ? { teamDomain: env.CF_ACCESS_TEAM_DOMAIN.replace(/^https?:\/\//, '').replace(/\/+$/, '') }
      : {}),
    ...(env.CF_ACCESS_AUD ? { aud: env.CF_ACCESS_AUD } : {}),
  };
}

export type AccessVerdict = 'allow' | 'deny' | 'not_configured';

const keySets = new Map<string, JWTVerifyGetKey>();
function keysFor(teamDomain: string): JWTVerifyGetKey {
  let keys = keySets.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL(`https://${teamDomain}/cdn-cgi/access/certs`));
    keySets.set(teamDomain, keys);
  }
  return keys;
}

/**
 * allow: a valid Access token for this application (or local development without Access);
 * deny: none, or not valid; not_configured: Access settings missing outside local.
 */
export async function checkAccess(
  token: string | null,
  config: AccessConfig,
  keys?: JWTVerifyGetKey,
): Promise<AccessVerdict> {
  if (!config.teamDomain || !config.aud)
    return config.appEnv === 'local' ? 'allow' : 'not_configured';
  if (!token) return 'deny';
  try {
    await jwtVerify(token, keys ?? keysFor(config.teamDomain), {
      issuer: `https://${config.teamDomain}`,
      audience: config.aud,
      algorithms: ['RS256'],
    });
    return 'allow';
  } catch {
    return 'deny';
  }
}
