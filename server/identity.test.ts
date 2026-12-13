import { env } from 'cloudflare:workers';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { dailyLimitUsd, identify } from './identity.ts';

const settings = env as unknown as Record<string, string | undefined>;
const TEAM = 'testers.cloudflareaccess.com';
const AUD = 'abc123';

let privateKey: CryptoKey;
let otherKey: CryptoKey;

beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = { ...(await exportJWK(pair.publicKey)), kid: 'key-1', alg: 'RS256' };

  // Access's certs endpoint, answering with the test key.
  vi.stubGlobal('fetch', async (url: string | URL) => {
    expect(String(url)).toBe(`https://${TEAM}/cdn-cgi/access/certs`);
    return Response.json({ keys: [jwk] });
  });
});

afterEach(() => {
  for (const name of Object.keys(settings)) delete settings[name];
});

const request = (headers: Record<string, string> = {}) => new Request('https://jabberjaw.test/api/me', { headers });

async function token(
  claims: Record<string, unknown>,
  { key = privateKey, audience = AUD, issuer = `https://${TEAM}` } = {},
) {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'RS256', kid: 'key-1' })
    .setIssuer(issuer)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime('1h')
    .sign(key);
}

describe('identify without checking the sign-in', () => {
  it("takes the email Access adds, or 'local' without one", async () => {
    expect(await identify(request({ 'Cf-Access-Authenticated-User-Email': 'Sis@Example.com' }))).toEqual({
      id: 'sis@example.com',
      isAdmin: true,
    });
    expect(await identify(request())).toEqual({ id: 'local', isAdmin: true });
  });

  it('makes only the listed people admins, once there are any', async () => {
    settings.JABBERJAW_ADMINS = 'me@example.com, other@example.com';
    const email = (address: string) => request({ 'Cf-Access-Authenticated-User-Email': address });
    expect((await identify(email('ME@example.com'))).isAdmin).toBe(true);
    expect((await identify(email('sis@example.com'))).isAdmin).toBe(false);
  });
});

describe('identify checking the sign-in', () => {
  const check = () => {
    settings.ACCESS_TEAM_DOMAIN = `https://${TEAM}/`;
    settings.ACCESS_AUD = `other-app, ${AUD}`;
  };

  it("reads the email from Access's token, in the header or the cookie", async () => {
    check();
    const signed = await token({ email: 'Sis@example.com' });
    expect((await identify(request({ 'Cf-Access-Jwt-Assertion': signed }))).id).toBe('sis@example.com');
    expect((await identify(request({ Cookie: `theme=dark; CF_Authorization=${signed}` }))).id).toBe('sis@example.com');
  });

  it('names a service token by its client ID', async () => {
    check();
    const signed = await token({ common_name: 'abcd.access' });
    expect((await identify(request({ 'Cf-Access-Jwt-Assertion': signed }))).id).toBe('service token abcd.access');
  });

  it("ignores the email header, and turns down a missing, forged or another app's token", async () => {
    check();
    const turnedDown = async (headers: Record<string, string>) =>
      expect(identify(request(headers))).rejects.toMatchObject({ status: 401 });

    await turnedDown({ 'Cf-Access-Authenticated-User-Email': 'me@example.com' });
    await turnedDown({ 'Cf-Access-Jwt-Assertion': await token({ email: 'me@example.com' }, { key: otherKey }) });
    await turnedDown({
      'Cf-Access-Jwt-Assertion': await token({ email: 'me@example.com' }, { audience: 'elsewhere' }),
    });
    await turnedDown({
      'Cf-Access-Jwt-Assertion': await token({ email: 'me@example.com' }, { issuer: 'https://evil.example' }),
    });
  });
});

describe('dailyLimitUsd', () => {
  it('reads a positive number, and otherwise means no limit', () => {
    settings.JABBERJAW_DAILY_LIMIT_USD = '2.50';
    expect(dailyLimitUsd()).toBe(2.5);
    for (const none of [undefined, '', '0', 'none']) {
      settings.JABBERJAW_DAILY_LIMIT_USD = none;
      expect(dailyLimitUsd()).toBeUndefined();
    }
  });
});
