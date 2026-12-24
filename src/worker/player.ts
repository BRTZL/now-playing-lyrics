import { DurableObject } from "cloudflare:workers";
import type { ConnectResult, Lyrics, Now, Track } from "../shared/types.ts";
import { findLyrics } from "./lyrics.ts";
import { advance, toSnapshot, type CurrentlyPlaying, type Snapshot } from "./spotify.ts";

const SNAPSHOT_TTL_MS = 3000;
const IDLE_TTL_MS = 8000;
const ENDED_TTL_MS = 1000;
const QUOTA_RETRY_FLOOR_MS = 60_000;
const DAY_MS = 86_400_000;

interface TokenResponse { access_token: string; expires_in: number; refresh_token?: string }

/** Points at a local fake during tests. Anything but loopback is ignored, so production cannot be redirected. */
function upstream(override: string | undefined, real: string): string {
  return override?.startsWith("http://127.0.0.1:") ? override : real;
}

/**
 * Single instance that owns the Spotify connection. Every viewer shares its
 * snapshot, so open tabs do not multiply Spotify calls, and token refreshes
 * cannot race: Spotify may invalidate a refresh token as soon as it is used.
 */
export class Player extends DurableObject<Env> {
  private snapshot: { value: Snapshot; at: number } | null = null;
  private poll: Promise<Now> | null = null;
  private refresh: Promise<string | null> | null = null;
  private lookups = new Map<string, Promise<Lyrics>>();
  private blockedUntil = 0;
  private readonly accounts: string;
  private readonly api: string;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.accounts = upstream(env.SPOTIFY_FAKE_URL, "https://accounts.spotify.com");
    this.api = upstream(env.SPOTIFY_FAKE_URL, "https://api.spotify.com");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS lyrics (id TEXT PRIMARY KEY, body TEXT NOT NULL, expires INTEGER NOT NULL)");
  }

  private get kv() {
    return this.ctx.storage.kv;
  }

  async now(retryQuota: boolean): Promise<Now> {
    if (!this.kv.get<string>("refreshToken")) {
      return { status: "disconnected", reason: this.kv.get<boolean>("expired") ? "expired" : "new" };
    }
    const quotaAt = this.kv.get<number>("quotaAt");
    if (quotaAt !== undefined) {
      if (!retryQuota || Date.now() - quotaAt < QUOTA_RETRY_FLOOR_MS) return { status: "quota" };
      this.kv.delete("quotaAt");
    }
    const cached = this.cached();
    if (cached) return cached;
    const wait = this.blockedUntil - Date.now();
    if (wait > 0) return { status: "unavailable", retryInMs: wait };
    this.poll ??= this.fetchNow().finally(() => (this.poll = null));
    return this.poll;
  }

  private cached(): Snapshot | null {
    if (!this.snapshot) return null;
    const age = Date.now() - this.snapshot.at;
    const { now, ended } = advance(this.snapshot.value, age);
    const ttl = ended ? ENDED_TTL_MS : now.status === "idle" ? IDLE_TTL_MS : SNAPSHOT_TTL_MS;
    return age < ttl ? now : null;
  }

  private async fetchNow(): Promise<Now> {
    try {
      let token = await this.accessToken(false);
      if (!token) return { status: "disconnected", reason: "expired" };
      let started = Date.now();
      let res = await this.currentlyPlaying(token);
      if (res.status === 401) {
        token = await this.accessToken(true);
        if (!token) return { status: "disconnected", reason: "expired" };
        started = Date.now();
        res = await this.currentlyPlaying(token);
      }
      if (res.status === 429) return await this.limited(res);
      if (!res.ok) throw new Error(`currently-playing returned ${res.status}`);

      const body = res.status === 204 ? null : await res.json<CurrentlyPlaying>();
      // Spotify read the position somewhere between request and response.
      const at = (started + Date.now()) / 2;
      this.snapshot = { value: toSnapshot(body), at };
      return advance(this.snapshot.value, Date.now() - at).now;
    } catch (error) {
      console.error("now-playing failed", String(error));
      this.blockedUntil = Date.now() + 5000;
      return { status: "unavailable", retryInMs: 5000 };
    }
  }

  private currentlyPlaying(token: string): Promise<Response> {
    return fetch(`${this.api}/v1/me/player/currently-playing?additional_types=track,episode`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(8000),
    });
  }

  private async limited(res: Response): Promise<Now> {
    const body = await res.text();
    if (body.includes("QUOTA_EXCEEDED")) {
      this.kv.put("quotaAt", Date.now());
      return { status: "quota" };
    }
    const retryInMs = Math.max(1, Number(res.headers.get("Retry-After")) || 5) * 1000;
    this.blockedUntil = Date.now() + retryInMs;
    return { status: "unavailable", retryInMs };
  }

  /** Null means the connection is gone and the owner has to log in again. */
  private async accessToken(force: boolean): Promise<string | null> {
    const token = this.kv.get<string>("accessToken");
    if (!force && token && Date.now() < (this.kv.get<number>("accessExpires") ?? 0)) return token;
    this.refresh ??= this.refreshToken().finally(() => (this.refresh = null));
    return this.refresh;
  }

  private async refreshToken(): Promise<string | null> {
    const refreshToken = this.kv.get<string>("refreshToken");
    if (!refreshToken) return null;
    const res = await this.token({ grant_type: "refresh_token", refresh_token: refreshToken });
    // The owner may have reconnected while this was in flight; the newer login wins.
    if (this.kv.get<string>("refreshToken") !== refreshToken) return this.kv.get<string>("accessToken") ?? null;
    if (res.status === 400 && (await res.clone().text()).includes("invalid_grant")) {
      this.kv.delete("refreshToken");
      this.kv.delete("accessToken");
      this.kv.put("expired", true);
      this.snapshot = null;
      return null;
    }
    if (!res.ok) throw new Error(`token refresh returned ${res.status}`);
    const tokens = await res.json<TokenResponse>();
    this.store(tokens);
    return tokens.access_token;
  }

  private store(tokens: TokenResponse): void {
    this.kv.put("accessToken", tokens.access_token);
    this.kv.put("accessExpires", Date.now() + (tokens.expires_in - 60) * 1000);
    if (tokens.refresh_token) this.kv.put("refreshToken", tokens.refresh_token);
  }

  private token(form: Record<string, string>): Promise<Response> {
    return fetch(`${this.accounts}/api/token`, {
      method: "POST",
      headers: { Authorization: `Basic ${btoa(`${this.env.SPOTIFY_CLIENT_ID}:${this.env.SPOTIFY_CLIENT_SECRET}`)}` },
      body: new URLSearchParams(form),
      signal: AbortSignal.timeout(8000),
    });
  }

  /**
   * The first account to connect owns the page and nobody else can replace it.
   * Strangers cannot get there first: Spotify answers 403 to accounts that are
   * not on the app's own allowlist.
   */
  async linkAccount(code: string, redirectUri: string): Promise<ConnectResult> {
    try {
      const res = await this.token({ grant_type: "authorization_code", code, redirect_uri: redirectUri });
      if (!res.ok) throw new Error(`code exchange returned ${res.status}`);
      const tokens = await res.json<TokenResponse>();
      const me = await fetch(`${this.api}/v1/me`, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      if (me.status === 403) return "not-allowed";
      if (!me.ok) throw new Error(`profile returned ${me.status}`);
      const { id } = await me.json<{ id?: string }>();
      if (!id || !tokens.refresh_token) throw new Error("login response was incomplete");
      const owner = this.kv.get<string>("owner");
      if (owner && owner !== id) return "wrong-account";
      this.kv.put("owner", id);
      this.store(tokens);
      this.kv.delete("expired");
      this.kv.delete("quotaAt");
      this.snapshot = null;
      this.blockedUntil = 0;
      return "ok";
    } catch (error) {
      console.error("connect failed", String(error));
      return "failed";
    }
  }

  /** Only answers for the song playing now, so the endpoint cannot be used as an open lyrics proxy. */
  async lyrics(id: string): Promise<Lyrics | "not-current" | "unavailable"> {
    const row = this.ctx.storage.sql
      .exec<{ body: string }>("SELECT body FROM lyrics WHERE id = ? AND expires > ?", id, Date.now())
      .toArray()[0];
    if (row) return JSON.parse(row.body) as Lyrics;

    if (!this.snapshot) await this.now(false);
    const current = this.snapshot?.value;
    if (current?.status !== "track" || current.track.id !== id) return "not-current";
    let lookup = this.lookups.get(id);
    if (!lookup) {
      lookup = this.lookup(current.track).finally(() => this.lookups.delete(id));
      this.lookups.set(id, lookup);
    }
    return lookup.catch((error: unknown) => {
      console.error("lyrics lookup failed", String(error));
      return "unavailable" as const;
    });
  }

  private async lookup(track: Track): Promise<Lyrics> {
    const lyrics = await findLyrics(track);
    const now = Date.now();
    const ttl = lyrics.kind === "synced" ? 30 * DAY_MS : DAY_MS / 2;
    this.ctx.storage.sql.exec("DELETE FROM lyrics WHERE expires <= ?", now);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO lyrics VALUES (?, ?, ?)", track.id, JSON.stringify(lyrics), now + ttl);
    return lyrics;
  }
}
