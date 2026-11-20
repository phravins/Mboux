/* Sign in with Google or Microsoft (OAuth 2.0 authorisation code flow with PKCE).
   The app registrations are your own: set GOOGLE_CLIENT_ID / GOOGLE_CLIENT_SECRET and
   MS_CLIENT_ID / MS_CLIENT_SECRET (and optionally MS_TENANT), plus PUBLIC_URL. */
import crypto from 'node:crypto';

export type OAuthProvider = 'google' | 'microsoft';

interface ProviderCfg {
  authUrl: string;
  tokenUrl: string;
  scope: string;
  clientId?: string;
  clientSecret?: string;
  extra: Record<string, string>;
}

function cfg(p: OAuthProvider): ProviderCfg {
  if (p === 'google')
    return {
      authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
      tokenUrl: 'https://oauth2.googleapis.com/token',
      scope: 'openid email profile https://mail.google.com/',
      clientId: process.env.GOOGLE_CLIENT_ID,
      clientSecret: process.env.GOOGLE_CLIENT_SECRET,
      // offline + consent: always hand back a refresh token, so mail keeps syncing.
      extra: { access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true' },
    };
  const tenant = process.env.MS_TENANT || 'common';
  return {
    authUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`,
    tokenUrl: `https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`,
    scope: 'openid email profile offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send',
    clientId: process.env.MS_CLIENT_ID,
    clientSecret: process.env.MS_CLIENT_SECRET,
    extra: { prompt: 'select_account' },
  };
}

export const oauthConfigured = (p: OAuthProvider) => !!cfg(p).clientId;
export const isOAuthProvider = (p: string): p is OAuthProvider => p === 'google' || p === 'microsoft';

const publicUrl = () => (process.env.PUBLIC_URL || `http://localhost:${process.env.PORT || 8787}`).replace(/\/$/, '');
export const redirectUri = (p: OAuthProvider) => `${publicUrl()}/api/oauth/${p}/callback`;

/* Sign-ins in progress, keyed by the random `state` sent to the provider. */
interface Pending {
  provider: OAuthProvider;
  verifier: string;
  /* Set when an already signed-in user is adding another account. */
  userId?: string;
  loginHint?: string;
  at: number;
}
const pending = new Map<string, Pending>();
setInterval(() => {
  const old = Date.now() - 10 * 60_000;
  for (const [k, v] of pending) if (v.at < old) pending.delete(k);
}, 60_000).unref();

export function startUrl(p: OAuthProvider, opts: { userId?: string; loginHint?: string }) {
  const c = cfg(p);
  if (!c.clientId) throw new Error(`${p === 'google' ? 'Google' : 'Microsoft'} sign-in is not set up on this server.`);
  const state = crypto.randomBytes(24).toString('base64url');
  const verifier = crypto.randomBytes(48).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  pending.set(state, { provider: p, verifier, userId: opts.userId, loginHint: opts.loginHint, at: Date.now() });
  const q = new URLSearchParams({
    client_id: c.clientId,
    redirect_uri: redirectUri(p),
    response_type: 'code',
    scope: c.scope,
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    ...c.extra,
    ...(opts.loginHint ? { login_hint: opts.loginHint } : {}),
  });
  return `${c.authUrl}?${q}`;
}

export function takePending(state: string): Pending | null {
  const p = pending.get(state);
  if (!p) return null;
  pending.delete(state);
  return p;
}

export interface TokenSet {
  accessToken: string;
  expiresAt: number;
  refreshToken?: string;
  email?: string;
  name?: string;
}

/* The provider answered but refused (for example, the refresh token was revoked or expired). */
export class OAuthRefused extends Error {}

async function tokenRequest(p: OAuthProvider, body: Record<string, string>): Promise<TokenSet> {
  const c = cfg(p);
  const r = await fetch(c.tokenUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
    body: new URLSearchParams({ client_id: c.clientId!, ...(c.clientSecret ? { client_secret: c.clientSecret } : {}), ...body }),
    signal: AbortSignal.timeout(15_000),
  });
  const data = (await r.json().catch(() => ({}))) as Record<string, any>;
  if (!r.ok || !data.access_token) {
    const why = String(data.error_description || data.error || `HTTP ${r.status}`).split('\n')[0].slice(0, 200);
    if (data.error === 'invalid_grant' || r.status === 400 || r.status === 401) throw new OAuthRefused(why);
    throw new Error(why);
  }
  const claims = data.id_token ? decodeJwt(String(data.id_token)) : {};
  return {
    accessToken: String(data.access_token),
    expiresAt: Date.now() + (Number(data.expires_in) || 3600) * 1000,
    refreshToken: data.refresh_token ? String(data.refresh_token) : undefined,
    email: String(claims.email || claims.preferred_username || '').toLowerCase() || undefined,
    name: claims.name ? String(claims.name) : undefined,
  };
}

export const exchangeCode = (p: OAuthProvider, code: string, verifier: string) =>
  tokenRequest(p, { grant_type: 'authorization_code', code, redirect_uri: redirectUri(p), code_verifier: verifier });

export const refreshAccess = (p: OAuthProvider, refreshToken: string) =>
  tokenRequest(p, { grant_type: 'refresh_token', refresh_token: refreshToken, ...(p === 'microsoft' ? { scope: cfg(p).scope } : {}) });

/* The id_token came straight from the provider's token endpoint over TLS, so its claims can be read as they are. */
function decodeJwt(t: string): Record<string, unknown> {
  try {
    return JSON.parse(Buffer.from(t.split('.')[1], 'base64url').toString('utf8'));
  } catch {
    return {};
  }
}
