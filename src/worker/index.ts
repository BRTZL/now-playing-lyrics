import type { ConnectResult, Pairing } from "../shared/types.ts";
import { parseCommand } from "./command.ts";

export { Player } from "./player.ts";

const STATE_COOKIE = "spotify_state";
const DEVICE_COOKIE = "device";
const PAIRING_COOKIE = "pairing";
/** The longest lifetime browsers accept. */
const DEVICE_MAX_AGE = 400 * 86_400;
const SCOPES = "user-read-currently-playing user-read-playback-state user-modify-playback-state";
const TOKEN = /^[\w-]{32}$/;

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const player = env.PLAYER.get(env.PLAYER.idFromName("owner"));
    const device = cookie(request, DEVICE_COOKIE);

    if (request.method === "POST") {
      // Cookies alone would also be sent by pages on sibling subdomains.
      if (request.headers.get("Origin") !== env.PUBLIC_URL) return json({ error: "forbidden" }, 403);
      switch (url.pathname) {
        case "/api/control": {
          const command = parseCommand(await request.json().catch(() => null));
          if (!command) return json({ error: "bad command" }, 400);
          return json({ result: await player.control(device, command) });
        }
        case "/api/pair": {
          const { id, secret, code } = await player.startPairing();
          const body: Pairing = { url: `${env.PUBLIC_URL}/pair?c=${id}`, check: code };
          return json(body, 200, setCookie(env, PAIRING_COOKIE, secret, 300, "/api/pair", "Strict"));
        }
        case "/api/pair/approve":
          return json({ result: await player.approvePairing(device, url.searchParams.get("c") ?? "") });
        case "/api/pair/claim": {
          const claim = await player.claimPairing(cookie(request, PAIRING_COOKIE) ?? "");
          return claim.state === "ok"
            ? json({ state: "ok" }, 200, deviceCookie(env, claim.device))
            : json({ state: claim.state });
        }
        default:
          return new Response("Not found", { status: 404 });
      }
    }
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });

    switch (url.pathname) {
      case "/api/now": {
        const [now, unlocked] = await Promise.all([player.now(url.searchParams.has("retry")), device ? player.unlocked(device) : false]);
        return json({ ...now, unlocked });
      }
      case "/api/lyrics": {
        const lyrics = await player.lyrics(url.searchParams.get("id") ?? "");
        if (lyrics === "not-current") return json({ error: lyrics }, 409);
        if (lyrics === "unavailable") return json({ error: lyrics }, 503);
        return json(lyrics);
      }
      case "/api/pair":
        return json({ check: await player.pairingCode(url.searchParams.get("c") ?? ""), unlocked: await player.unlocked(device) });
      case "/login":
        return login(env, url.searchParams.get("pair") ?? "");
      case "/callback": {
        const [expected, pairing] = (cookie(request, STATE_COOKIE) ?? "").split(".");
        const code = url.searchParams.get("code");
        if (!expected || url.searchParams.get("state") !== expected) return finish(env, "failed");
        if (!code) return finish(env, "denied");
        const { result, device: added } = await player.linkAccount(code, `${env.PUBLIC_URL}/callback`);
        return finish(env, result, added, pairing);
      }
      default:
        return new Response("Not found", { status: 404 });
    }
  },
} satisfies ExportedHandler<Env>;

function json(body: unknown, status = 200, setCookie?: string): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (setCookie) headers.set("Set-Cookie", setCookie);
  return Response.json(body, { status, headers });
}

function login(env: Env, pairing: string): Response {
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) return finish(env, "unconfigured");
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: env.SPOTIFY_CLIENT_ID,
    response_type: "code",
    redirect_uri: `${env.PUBLIC_URL}/callback`,
    scope: SCOPES,
    state,
  });
  const value = TOKEN.test(pairing) ? `${state}.${pairing}` : state;
  return redirect(`https://accounts.spotify.com/authorize?${params}`, [stateCookie(env, value, 600)]);
}

function finish(env: Env, result: ConnectResult, device?: string, pairing?: string): Response {
  const cookies = [stateCookie(env, "", 0)];
  if (result !== "ok") return redirect(`${env.PUBLIC_URL}/?connect=${result}`, cookies);
  if (device) cookies.push(deviceCookie(env, device));
  return redirect(pairing ? `${env.PUBLIC_URL}/pair?c=${pairing}` : `${env.PUBLIC_URL}/`, cookies);
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
}

/** Lax, not Strict: the callback is a cross-site navigation from Spotify and must carry the cookie. */
function stateCookie(env: Env, value: string, maxAge: number): string {
  return setCookie(env, STATE_COOKIE, value, maxAge, "/callback", "Lax");
}

function deviceCookie(env: Env, token: string): string {
  return setCookie(env, DEVICE_COOKIE, token, DEVICE_MAX_AGE, "/", "Strict");
}

function setCookie(env: Env, name: string, value: string, maxAge: number, path: string, sameSite: "Lax" | "Strict"): string {
  const secure = env.PUBLIC_URL.startsWith("https:") ? "; Secure" : "";
  return `${name}=${value}; Path=${path}; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure}`;
}

function cookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, value] = part.trim().split("=");
    if (key === name) return value;
  }
  return undefined;
}
