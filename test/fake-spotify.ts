import { createServer } from "node:http";

/** Stand-in for accounts.spotify.com and api.spotify.com. Every account has its own tokens, which rotate and may not be reused. */
export function fakeSpotify(port: number) {
  const generation: Record<string, number> = {};
  const access: Record<string, string> = {};
  const state = {
    current: null as object | null,
    /** What accounts other than the first one play. */
    others: {} as Record<string, object | null>,
    /** The account that signs in next. */
    user: "first",
    allowed: true,
    failNext: null as null | { status: number; body?: string; headers?: Record<string, string> },
    revoked: false,
    polls: 0,
    refreshes: 0,
    reused: 0,
    onCommand: (_command: string, _query: URLSearchParams) => {},
    slowRefreshMs: 150,
    expireAccess() {
      for (const user in access) access[user] = "";
    },
    commands: [] as string[],
    failCommand: null as null | number,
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
      let user = state.user;
      if (form.get("grant_type") === "refresh_token") {
        state.refreshes++;
        await new Promise((r) => setTimeout(r, state.slowRefreshMs));
        if (state.revoked) return send(400, { error: "invalid_grant" });
        const [, owner = "", used] = form.get("refresh_token")!.split("-");
        user = owner;
        if (used !== String(generation[user])) {
          state.reused++;
          return send(400, { error: "invalid_grant" });
        }
      } else if (form.get("code") !== "good") return send(400, { error: "invalid_grant" });
      const count = (generation[user] = (generation[user] ?? 0) + 1);
      access[user] = `access-${user}-${count}`;
      return send(200, { access_token: access[user], expires_in: 3600, refresh_token: `refresh-${user}-${count}` });
    }
    const bearer = req.headers.authorization?.replace("Bearer ", "") ?? "";
    const user = bearer.split("-")[1] ?? "";
    if (path === "/v1/me") return state.allowed ? send(200, { id: user }) : send(403, {});
    const command = /^\/v1\/me\/player\/(play|pause|next|previous|volume)$/.exec(path)?.[1];
    if (!command) {
      state.polls++;
    }
    if (!bearer || access[user] !== bearer) return send(401, {});
    if (command) {
      state.commands.push(`${user === "first" ? "" : `${user}: `}${req.method} ${req.url!.replace("/v1/me/player/", "")}`);
      if (state.failCommand) return send(state.failCommand, {});
      state.onCommand(command, new URL(req.url!, "http://x").searchParams);
      return send(204);
    }
    if (state.failNext) {
      const f = state.failNext;
      state.failNext = null;
      return send(f.status, f.body ?? {}, f.headers);
    }
    const current = user in state.others ? state.others[user] : state.current;
    return current ? send(200, current) : send(204);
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
