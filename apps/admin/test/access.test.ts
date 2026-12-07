import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose';
import { beforeAll, describe, expect, it } from 'vitest';
import { accessConfig, checkAccess } from '../lib/server/access';

const TEAM = 'flatrimony-test.cloudflareaccess.com';
const AUD = 'aud-tag-of-the-admin-application';
const config = { appEnv: 'staging', teamDomain: TEAM, aud: AUD };

let keys: ReturnType<typeof createLocalJWKSet>;
let privateKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'k1', alg: 'RS256' };
  keys = createLocalJWKSet({ keys: [jwk] });
});

const token = (claims: { iss?: string; aud?: string; exp?: string } = {}) =>
  new SignJWT({ email: 'staff@example.test' })
    .setProtectedHeader({ alg: 'RS256', kid: 'k1' })
    .setIssuer(claims.iss ?? `https://${TEAM}`)
    .setAudience(claims.aud ?? AUD)
    .setIssuedAt()
    .setExpirationTime(claims.exp ?? '5m')
    .sign(privateKey);

describe('Cloudflare Access in front of the admin app', () => {
  it('lets through a valid token for this application', async () => {
    expect(await checkAccess(await token(), config, keys)).toBe('allow');
  });

  it('refuses no token, another application, another team, or an expired token', async () => {
    expect(await checkAccess(null, config, keys)).toBe('deny');
    expect(await checkAccess(await token({ aud: 'another-app' }), config, keys)).toBe('deny');
    expect(
      await checkAccess(await token({ iss: 'https://evil.cloudflareaccess.com' }), config, keys),
    ).toBe('deny');
    expect(await checkAccess(await token({ exp: '-1m' }), config, keys)).toBe('deny');
    expect(await checkAccess('not.a.token', config, keys)).toBe('deny');
  });

  it('refuses a token signed with a shared secret (only RS256 from Access)', async () => {
    const forged = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuer(`https://${TEAM}`)
      .setAudience(AUD)
      .setExpirationTime('5m')
      .sign(new TextEncoder().encode('a-shared-secret-of-at-least-32-bytes!!'));
    expect(await checkAccess(forged, config, keys)).toBe('deny');
  });

  it('fails closed outside local without settings; locally it is skipped', async () => {
    expect(await checkAccess(null, { appEnv: 'staging' })).toBe('not_configured');
    expect(await checkAccess(null, { appEnv: 'production' })).toBe('not_configured');
    expect(await checkAccess(null, { appEnv: 'local' })).toBe('allow');
    expect(await checkAccess(null, { appEnv: '' })).toBe('not_configured');
  });

  it('reads the team domain however it is written', () => {
    expect(
      accessConfig({
        APP_ENV: 'staging',
        CF_ACCESS_TEAM_DOMAIN: `https://${TEAM}/`,
        CF_ACCESS_AUD: AUD,
      }),
    ).toEqual(config);
  });
});

describe('what skips the Access check', () => {
  it('only the public build assets, exactly', async () => {
    const { isPublicAsset } = await import('../proxy');
    expect(isPublicAsset('/_next/static/chunks/app.js')).toBe(true);
    expect(isPublicAsset('/favicon.ico')).toBe(true);
    for (const p of [
      '/favicon.icoX',
      '/favicon_ico',
      '/_next/staticX',
      '/_next/image',
      '/_next/imageX',
      '/',
      '/api/v1/admin/me',
    ])
      expect(isPublicAsset(p), p).toBe(false);
  });
});
