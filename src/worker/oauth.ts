export const SCOPES = "user-read-currently-playing user-read-playback-state user-modify-playback-state";

export interface TokenResponse { access_token: string; expires_in: number; refresh_token?: string; scope?: string }

/** Points at a local fake during tests. Anything but loopback is ignored, so production cannot be redirected. */
export function upstream(env: Env, real: string): string {
  return env.SPOTIFY_FAKE_URL?.startsWith("http://127.0.0.1:") ? env.SPOTIFY_FAKE_URL : real;
}

export function requestToken(env: Env, form: Record<string, string>): Promise<Response> {
  return fetch(`${upstream(env, "https://accounts.spotify.com")}/api/token`, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${env.SPOTIFY_CLIENT_ID}:${env.SPOTIFY_CLIENT_SECRET}`)}` },
    body: new URLSearchParams(form),
    signal: AbortSignal.timeout(8000),
  });
}

/** Turns a login code into tokens and the account they belong to. Spotify answers 403 to people the app's owner has not added. */
export async function exchangeCode(env: Env, code: string, redirectUri: string): Promise<{ user: string; tokens: TokenResponse } | "not-allowed"> {
  const res = await requestToken(env, { grant_type: "authorization_code", code, redirect_uri: redirectUri });
  if (!res.ok) throw new Error(`code exchange returned ${res.status}`);
  const tokens = await res.json<TokenResponse>();
  const me = await fetch(`${upstream(env, "https://api.spotify.com")}/v1/me`, {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
    signal: AbortSignal.timeout(8000),
  });
  if (me.status === 403) return "not-allowed";
  if (!me.ok) throw new Error(`profile returned ${me.status}`);
  const { id } = await me.json<{ id?: string }>();
  if (!id || !tokens.refresh_token) throw new Error("login response was incomplete");
  return { user: id, tokens };
}
