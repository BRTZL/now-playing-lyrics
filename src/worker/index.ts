import type { ConnectResult } from "../shared/types.ts";

export { Player } from "./player.ts";

const STATE_COOKIE = "spotify_state";

export default {
  async fetch(request, env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "GET") return new Response("Method not allowed", { status: 405 });
    const player = env.PLAYER.get(env.PLAYER.idFromName("owner"));

    switch (url.pathname) {
      case "/api/now":
        return json(await player.now(url.searchParams.has("retry")));
      case "/api/lyrics": {
        const lyrics = await player.lyrics(url.searchParams.get("id") ?? "");
        if (lyrics === "not-current") return json({ error: lyrics }, 409);
        if (lyrics === "unavailable") return json({ error: lyrics }, 503);
        return json(lyrics);
      }
      case "/login":
        return login(env);
      case "/callback": {
        const expected = cookie(request, STATE_COOKIE);
        const code = url.searchParams.get("code");
        if (!expected || url.searchParams.get("state") !== expected) return finish(env, "failed");
        if (!code) return finish(env, "denied");
        return finish(env, await player.linkAccount(code, `${env.PUBLIC_URL}/callback`));
      }
      default:
        return new Response("Not found", { status: 404 });
    }
  },
} satisfies ExportedHandler<Env>;

function json(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function login(env: Env): Response {
  if (!env.SPOTIFY_CLIENT_ID || !env.SPOTIFY_CLIENT_SECRET) return finish(env, "unconfigured");
  const state = crypto.randomUUID();
  const params = new URLSearchParams({
    client_id: env.SPOTIFY_CLIENT_ID,
    response_type: "code",
    redirect_uri: `${env.PUBLIC_URL}/callback`,
    scope: "user-read-currently-playing",
    state,
  });
  return redirect(`https://accounts.spotify.com/authorize?${params}`, stateCookie(env, state, 600));
}

function finish(env: Env, result: ConnectResult): Response {
  return redirect(result === "ok" ? `${env.PUBLIC_URL}/` : `${env.PUBLIC_URL}/?connect=${result}`, stateCookie(env, "", 0));
}

function redirect(location: string, setCookie: string): Response {
  return new Response(null, {
    status: 302,
    headers: { Location: location, "Set-Cookie": setCookie, "Cache-Control": "no-store" },
  });
}

/** Lax, not Strict: the callback is a cross-site navigation from Spotify and must carry the cookie. */
function stateCookie(env: Env, value: string, maxAge: number): string {
  const secure = env.PUBLIC_URL.startsWith("https:") ? "; Secure" : "";
  return `${STATE_COOKIE}=${value}; Path=/callback; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function cookie(request: Request, name: string): string | undefined {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, value] = part.trim().split("=");
    if (key === name) return value;
  }
  return undefined;
}
