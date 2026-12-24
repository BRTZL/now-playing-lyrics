import type { ConnectResult, Now, Pairing } from "../shared/types.ts";
import { parseCommand } from "./command.ts";
import { SCOPES } from "./oauth.ts";
import type { Player } from "./player.ts";

export { Player } from "./player.ts";

const STATE_COOKIE = "spotify_state";
const DEVICE_COOKIE = "device";
const PAIRING_COOKIE = "pairing";
/** The longest lifetime browsers accept. */
const DEVICE_MAX_AGE = 400 * 86_400;
const TOKEN = /^[\w-]{32}$/;
const SIGNED_OUT: Now = { status: "disconnected", reason: "new" };

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    const site = env.PUBLIC_URL || url.origin;
    const player = env.PLAYER.get(env.PLAYER.idFromName("owner"));
    const device = cookie(request, DEVICE_COOKIE);

    if (request.method === "POST") {
      // Cookies alone would also be sent by pages on sibling subdomains.
      if (request.headers.get("Origin") !== site) return json({ error: "forbidden" }, 403);
      switch (url.pathname) {
        case "/api/control": {
          const command = parseCommand(await request.json().catch(() => null));
          if (!command) return json({ error: "bad command" }, 400);
          return json({ result: await player.control(device, command) });
        }
        case "/api/sign-out":
        case "/api/disconnect": {
          await (url.pathname === "/api/disconnect" ? player.disconnect(device) : player.signOut(device));
          return json({ result: "ok" }, 200, setCookie(site, DEVICE_COOKIE, "", 0, "/", "Strict"));
        }
        case "/api/pair": {
          const { id, secret, code } = await player.startPairing();
          const body: Pairing = { url: `${site}/pair?c=${id}`, check: code };
          return json(body, 200, setCookie(site, PAIRING_COOKIE, secret, 300, "/api/pair", "Strict"));
        }
        case "/api/pair/approve":
          return json({ result: await player.approvePairing(device, url.searchParams.get("c") ?? "") });
        case "/api/pair/claim": {
          const claim = await player.claimPairing(cookie(request, PAIRING_COOKIE) ?? "");
          return claim.state === "ok" ? json({ state: "ok" }, 200, deviceCookie(site, claim.device)) : json({ state: claim.state });
        }
        default:
          return new Response("Not found", { status: 404 });
      }
    }
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });

    switch (url.pathname) {
      case "/api/now": {
        if (!device) return json(SIGNED_OUT);
        const now = await player.now(device, url.searchParams.has("retry"));
        return now === "signed-out" ? json(SIGNED_OUT, 200, setCookie(site, DEVICE_COOKIE, "", 0, "/", "Strict")) : json(now);
      }
      case "/api/lyrics": {
        const lyrics = await player.lyrics(device, url.searchParams.get("id") ?? "");
        if (lyrics === "not-current") return json({ error: lyrics }, 409);
        return lyrics === "unavailable" ? json({ error: lyrics }, 503) : json(lyrics);
      }
      case "/api/pair": {
        const [check, signedIn] = await Promise.all([
          player.pairingCode(url.searchParams.get("c") ?? ""),
          player.connected(device),
        ]);
        return json({ check, signedIn });
      }
      case "/login":
        return login(env, site, url.searchParams.get("pair") ?? "");
      case "/callback":
        return callback(request, player, site, url);
      default:
        return new Response("Not found", { status: 404 });
    }
  },
} satisfies ExportedHandler<Env>;

function json(body: unknown, status = 200, cookie?: string): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (cookie) headers.set("Set-Cookie", cookie);
  return Response.json(body, { status, headers });
}

function login(env: Env, site: string, pairing: string): Response {
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) return failed(site, "unconfigured");
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: env.SPOTIFY_CLIENT_ID,
    response_type: "code",
    redirect_uri: `${site}/callback`,
    scope: SCOPES,
    state,
  });
  const value = TOKEN.test(pairing) ? `${state}.${pairing}` : state;
  return redirect(`https://accounts.spotify.com/authorize?${params}`, [stateCookie(site, value, 600)]);
}

async function callback(request: Request, player: DurableObjectStub<Player>, site: string, url: URL): Promise<Response> {
  const [expected, pairing] = (cookie(request, STATE_COOKIE) ?? "").split(".");
  const code = url.searchParams.get("code");
  if (!expected || url.searchParams.get("state") !== expected) return failed(site, "failed");
  if (!code) return failed(site, "denied");
  const { result, device } = await player.linkAccount(code, `${site}/callback`);
  if (result !== "ok" || !device) return failed(site, result);
  return redirect(pairing ? `${site}/pair?c=${pairing}` : `${site}/`, [stateCookie(site, "", 0), deviceCookie(site, device)]);
}

function failed(site: string, result: ConnectResult): Response {
  return redirect(`${site}/?connect=${result}`, [stateCookie(site, "", 0)]);
}

function redirect(location: string, cookies: string[]): Response {
  const headers = new Headers({ Location: location, "Cache-Control": "no-store" });
  for (const c of cookies) headers.append("Set-Cookie", c);
  return new Response(null, { status: 302, headers });
}

/** Lax, not Strict: the callback is a cross-site navigation from Spotify and must carry the cookie. */
function stateCookie(site: string, value: string, maxAge: number): string {
  return setCookie(site, STATE_COOKIE, value, maxAge, "/callback", "Lax");
}

function deviceCookie(site: string, token: string): string {
  return setCookie(site, DEVICE_COOKIE, token, DEVICE_MAX_AGE, "/", "Strict");
}

function setCookie(site: string, name: string, value: string, maxAge: number, path: string, sameSite: "Lax" | "Strict"): string {
  const secure = site.startsWith("https:") ? "; Secure" : "";
  return `${name}=${value}; Path=${path}; HttpOnly; SameSite=${sameSite}; Max-Age=${maxAge}${secure}`;
}

function cookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, value] = part.trim().split("=");
    if (key === name) return value;
  }
  return undefined;
}
