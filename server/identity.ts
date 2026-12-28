/**
 * Who's asking: the person Cloudflare Access signed in, so each tester has their own trips, and a
 * daily limit on what their stories cost.
 *
 * - `identify(request)` reads the person from Access's signed token, when the deployment is set up
 *   to check it (`ACCESS_TEAM_DOMAIN` and `ACCESS_AUD`), or else from the email header Access adds.
 *   With neither, as under `npm run dev`, everyone is "local". Throws a 401 when the token is checked
 *   and missing or wrong.
 * - `isAdmin(person)`: the people in `JABBERJAW_ADMINS` see everyone's trips and spending and have no
 *   limit. When it isn't set, everyone is an admin, as before there were testers.
 * - `dailyLimitUsd()`: what a tester's stories and speech may cost a day, from `JABBERJAW_DAILY_LIMIT_USD`.
 */
import { env } from 'cloudflare:workers';
import { HTTPException } from 'hono/http-exception';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export type Person = {
  /** Their email address, or for a service token "service token <its client ID>". "local" when nobody's signed in. */
  id: string;
  isAdmin: boolean;
};

/** Settings, kept as secrets so they needn't be in the repository (server/env.d.ts). */
function setting(name: 'ACCESS_TEAM_DOMAIN' | 'ACCESS_AUD' | 'JABBERJAW_ADMINS'): string {
  return env[name]?.trim() ?? '';
}

const list = (value: string) =>
  value
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);

let keys: { team: string; get: JWTVerifyGetKey } | undefined;

/** The entry point: who sent this request. */
export async function identify(request: Request): Promise<Person> {
  const id = await signedInAs(request);
  return { id, isAdmin: isAdmin(id) };
}

export function isAdmin(id: string): boolean {
  const admins = list(setting('JABBERJAW_ADMINS').toLowerCase());
  return !admins.length || admins.includes(id.toLowerCase());
}

/** What a tester may spend a day, in US dollars, or undefined for no limit. */
export function dailyLimitUsd(): number | undefined {
  const limit = Number.parseFloat(env.JABBERJAW_DAILY_LIMIT_USD ?? '');
  return Number.isFinite(limit) && limit > 0 ? limit : undefined;
}

async function signedInAs(request: Request): Promise<string> {
  const team = setting('ACCESS_TEAM_DOMAIN')
    .replace(/^https?:\/\//, '')
    .replace(/\/.*$/, '');
  const audiences = list(setting('ACCESS_AUD'));
  if (!team || !audiences.length) {
    // Not checked: Access adds this header to every request it lets through.
    return request.headers.get('Cf-Access-Authenticated-User-Email')?.toLowerCase() || 'local';
  }

  const token = request.headers.get('Cf-Access-Jwt-Assertion') ?? cookie(request, 'CF_Authorization');
  if (!token) throw new HTTPException(401, { message: 'Sign in first: there was no Cloudflare Access sign-in.' });

  // Access's signing keys for this team, fetched once an isolate and refreshed as jose needs
  // (https://developers.cloudflare.com/cloudflare-one/identity/authorization-cookie/validating-json/).
  if (keys?.team !== team) keys = { team, get: createRemoteJWKSet(new URL(`https://${team}/cdn-cgi/access/certs`)) };

  try {
    const { payload } = await jwtVerify(token, keys.get, { issuer: `https://${team}`, audience: audiences });
    if (typeof payload.email === 'string' && payload.email) return payload.email.toLowerCase();

    // A service token's sign-in has no email, only the token's client ID.
    if (typeof payload.common_name === 'string' && payload.common_name) return `service token ${payload.common_name}`;
  } catch (error) {
    console.error('[identity]', error);
  }

  throw new HTTPException(401, { message: "Sign in again: the Cloudflare Access sign-in couldn't be checked." });
}

function cookie(request: Request, name: string): string | undefined {
  for (const pair of (request.headers.get('Cookie') ?? '').split(';')) {
    const [key, ...value] = pair.trim().split('=');
    if (key === name) return value.join('=');
  }

  return undefined;
}
