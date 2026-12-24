import { createServer } from "node:http";

/** Stand-in for accounts.spotify.com and api.spotify.com that rotates refresh tokens and rejects reuse. */
export function fakeSpotify(port: number) {
  const state = {
    current: null as object | null,
    user: "owner",
    allowed: true,
    failNext: null as null | { status: number; body?: string; headers?: Record<string, string> },
    revoked: false,
    generation: 0,
    polls: 0,
    refreshes: 0,
    reused: 0,
    expireAccess() {
      state.validAccess = "";
    },
    validAccess: "",
  };
  const server = createServer(async (req, res) => {
    const send = (status: number, body?: unknown, headers = {}) => {
      res.writeHead(status, { "Content-Type": "application/json", ...headers });
      res.end(body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body));
    };
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const path = new URL(req.url!, "http://x").pathname;
    if (path === "/api/token") {
      const form = new URLSearchParams(raw);
      if (form.get("grant_type") === "refresh_token") {
        state.refreshes++;
        await new Promise((r) => setTimeout(r, 150));
        if (state.revoked) return send(400, { error: "invalid_grant" });
        if (form.get("refresh_token") !== `refresh-${state.generation}`) {
          state.reused++;
          return send(400, { error: "invalid_grant" });
        }
      } else if (form.get("code") !== "good") return send(400, { error: "invalid_grant" });
      state.generation++;
      const access = `access-${state.generation}`;
      state.validAccess = access;
      return send(200, { access_token: access, expires_in: 3600, refresh_token: `refresh-${state.generation}` });
    }
    if (path === "/v1/me") return state.allowed ? send(200, { id: state.user }) : send(403, {});
    state.polls++;
    if (req.headers.authorization !== `Bearer ${state.validAccess}`) return send(401, {});
    if (state.failNext) {
      const f = state.failNext;
      state.failNext = null;
      return send(f.status, f.body ?? {}, f.headers);
    }
    return state.current ? send(200, state.current) : send(204);
  });
  server.listen(port, "127.0.0.1");
  return { state, close: () => server.close() };
}

export function playing(overrides: Record<string, unknown> = {}, item: Record<string, unknown> = {}) {
  return {
    is_playing: true,
    progress_ms: 60_000,
    currently_playing_type: "track",
    item: {
      id: "kuzu", uri: "spotify:track:kuzu", type: "track", name: "Kuzu Kuzu", duration_ms: 233_000,
      artists: [{ name: "Tarkan" }], album: { name: "Karma", images: [] },
      external_urls: { spotify: "https://open.spotify.com/track/kuzu" }, ...item,
    },
    ...overrides,
  };
}
