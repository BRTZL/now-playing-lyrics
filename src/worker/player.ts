import { DurableObject } from "cloudflare:workers";
import type { Command, CommandResult, ConnectResult, Lyrics, Now, Track } from "../shared/types.ts";
import { digest, randomToken } from "./tokens.ts";
import { findLyrics } from "./lyrics.ts";
import { exchangeCode, requestToken, upstream, type TokenResponse } from "./oauth.ts";
import { advance, toSnapshot, type CurrentlyPlaying, type Snapshot } from "./spotify.ts";

const SNAPSHOT_TTL_MS = 3000;
const IDLE_TTL_MS = 8000;
const ENDED_TTL_MS = 1000;
const QUOTA_RETRY_FLOOR_MS = 60_000;
const DAY_MS = 86_400_000;
/** Spotify takes a moment to reflect a command, so answers are reused only briefly after one. */
const SETTLING_MS = 4000;
const SETTLING_TTL_MS = 600;
const PAIRING_MS = 5 * 60_000;
const MAX_PAIRINGS = 200;

async function newDevice(): Promise<{ token: string; hash: string }> {
  const token = randomToken();
  return { token, hash: await digest(token) };
}

/**
 * Single instance that owns the Spotify connection. Every screen shares its
 * snapshot, so open tabs do not multiply Spotify calls, and token refreshes
 * cannot race: Spotify may invalidate a refresh token as soon as it is used.
 */
export class Player extends DurableObject<Env> {
  private snapshot: { value: Snapshot; at: number } | null = null;
  private poll: Promise<Now> | null = null;
  private refresh: Promise<string | null> | null = null;
  private lookups = new Map<string, Promise<Lyrics>>();
  private blockedUntil = 0;
  private settlingUntil = 0;
  /** Bumped by every command so a poll that started before it cannot restore the old state. */
  private epoch = 0;
  private readonly api: string;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.api = upstream(env, "https://api.spotify.com");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS lyric_cache (id TEXT PRIMARY KEY, body TEXT NOT NULL, expires INTEGER NOT NULL)");
    ctx.storage.sql.exec("CREATE TABLE IF NOT EXISTS devices (token TEXT PRIMARY KEY, created INTEGER NOT NULL)");
    ctx.storage.sql.exec(
      "CREATE TABLE IF NOT EXISTS pairings (id TEXT PRIMARY KEY, secret TEXT NOT NULL, code TEXT NOT NULL, approved INTEGER NOT NULL DEFAULT 0, expires INTEGER NOT NULL)",
    );
  }

  private get kv() {
    return this.ctx.storage.kv;
  }

  async now(device: string | undefined, retryQuota: boolean): Promise<Now | "signed-out"> {
    return (await this.approved(device)) ? this.current(retryQuota) : "signed-out";
  }

  private async current(retryQuota: boolean): Promise<Now> {
    if (!this.kv.get<string>("refreshToken")) return { status: "disconnected", reason: "expired" };
    const quotaAt = this.kv.get<number>("quotaAt");
    if (quotaAt !== undefined) {
      if (!retryQuota || Date.now() - quotaAt < QUOTA_RETRY_FLOOR_MS) return { status: "quota" };
      this.kv.delete("quotaAt");
    }
    const cached = this.cached();
    if (cached) return cached;
    const wait = this.blockedUntil - Date.now();
    if (wait > 0) return { status: "unavailable", retryInMs: wait };
    if (!this.poll) {
      const poll: Promise<Now> = this.fetchNow().finally(() => {
        if (this.poll === poll) this.poll = null;
      });
      this.poll = poll;
    }
    return this.poll;
  }

  private cached(): Snapshot | null {
    if (!this.snapshot) return null;
    const age = Date.now() - this.snapshot.at;
    const { now, ended } = advance(this.snapshot.value, age);
    const usual = ended ? ENDED_TTL_MS : now.status === "idle" ? IDLE_TTL_MS : SNAPSHOT_TTL_MS;
    const ttl = Date.now() < this.settlingUntil ? Math.min(usual, SETTLING_TTL_MS) : usual;
    return age < ttl ? now : null;
  }

  private async fetchNow(): Promise<Now> {
    const epoch = this.epoch;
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
      if (!res.ok) throw new Error(`player returned ${res.status}`);

      const body = res.status === 204 ? null : await res.json<CurrentlyPlaying>();
      // Spotify read the position somewhere between request and response.
      const at = (started + Date.now()) / 2;
      const value = toSnapshot(body);
      if (epoch === this.epoch) this.snapshot = { value, at };
      return advance(value, Date.now() - at).now;
    } catch (error) {
      console.error("now-playing failed", String(error));
      this.blockedUntil = Date.now() + 5000;
      return { status: "unavailable", retryInMs: 5000 };
    }
  }

  private currentlyPlaying(token: string): Promise<Response> {
    return fetch(`${this.api}/v1/me/player?additional_types=track,episode`, {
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
    const res = await requestToken(this.env, { grant_type: "refresh_token", refresh_token: refreshToken });
    const body = await res.text();
    // Nothing may wait between this check and the writes below. A new login or a disconnect may have happened meanwhile, and either one wins.
    if (this.kv.get<string>("refreshToken") !== refreshToken) return this.kv.get<string>("accessToken") ?? null;
    if (res.status === 400 && body.includes("invalid_grant")) {
      this.kv.delete("refreshToken");
      this.kv.delete("accessToken");
      this.snapshot = null;
      return null;
    }
    if (!res.ok) throw new Error(`token refresh returned ${res.status}`);
    const tokens = JSON.parse(body) as TokenResponse;
    this.store(tokens);
    return tokens.access_token;
  }

  private store(tokens: TokenResponse): void {
    this.kv.put("accessToken", tokens.access_token);
    this.kv.put("accessExpires", Date.now() + (tokens.expires_in - 60) * 1000);
    if (tokens.refresh_token) this.kv.put("refreshToken", tokens.refresh_token);
  }

  /**
   * The first account to connect owns the page and nobody else can replace it.
   * Strangers cannot get there first: Spotify answers 403 to accounts that are
   * not on the app's own user list.
   */
  async linkAccount(code: string, redirectUri: string): Promise<{ result: ConnectResult; device?: string }> {
    try {
      const login = await exchangeCode(this.env, code, redirectUri);
      if (login === "not-allowed") return { result: login };
      const device = await newDevice();
      const owner = this.kv.get<string>("owner");
      if (owner && owner !== login.user) return { result: "wrong-account" };
      this.kv.put("owner", login.user);
      this.store(login.tokens);
      this.kv.delete("quotaAt");
      this.forgetSong();
      this.blockedUntil = 0;
      this.addDevice(device.hash);
      return { result: "ok", device: device.token };
    } catch (error) {
      console.error("connect failed", String(error));
      return { result: "failed" };
    }
  }

  /** The page is private: only browsers holding a token issued here may see or control anything. */
  private async approved(device: string | undefined): Promise<boolean> {
    if (!device) return false;
    return this.ctx.storage.sql.exec("SELECT 1 FROM devices WHERE token = ?", await digest(device)).toArray().length > 0;
  }

  /** Whether this browser may approve other screens: it needs a login that still works. */
  async connected(device: string | undefined): Promise<boolean> {
    return (await this.approved(device)) && this.kv.get("refreshToken") !== undefined;
  }

  private addDevice(hash: string): void {
    this.ctx.storage.sql.exec("INSERT INTO devices VALUES (?, ?)", hash, Date.now());
  }

  async signOut(device: string | undefined): Promise<void> {
    if (device) this.ctx.storage.sql.exec("DELETE FROM devices WHERE token = ?", await digest(device));
  }

  /** Deletes everything, the owner included, so the page is as new. */
  async disconnect(device: string | undefined): Promise<void> {
    if (!(await this.approved(device))) return;
    this.forgetSong();
    for (const [key] of [...this.kv.list()]) this.kv.delete(key);
    for (const table of ["devices", "pairings", "lyric_cache"]) this.ctx.storage.sql.exec(`DELETE FROM ${table}`);
  }

  private forgetSong(): void {
    this.epoch++;
    this.snapshot = null;
    this.poll = null;
  }

  async control(device: string | undefined, command: Command): Promise<CommandResult> {
    if (!(await this.approved(device))) return "signed-out";
    try {
      let token = await this.accessToken(false);
      if (!token) return "failed";
      let res = await this.send(token, command);
      // Only a 401 is safe to repeat. After any other failure a skip may already have happened.
      if (res.status === 401) {
        token = await this.accessToken(true);
        if (!token) return "failed";
        res = await this.send(token, command);
      }
      this.forgetSong();
      this.settlingUntil = Date.now() + SETTLING_MS;
      if (res.ok) return "ok";
      console.error("command failed", command.action, res.status);
      if (res.status === 429) await this.limited(res);
      return res.status === 403 ? "refused" : res.status === 404 ? "no-device" : "failed";
    } catch (error) {
      console.error("command failed", command.action, String(error));
      return "failed";
    }
  }

  private send(token: string, command: Command): Promise<Response> {
    const query = command.action === "volume" ? `?volume_percent=${command.volume}` : "";
    return fetch(`${this.api}/v1/me/player/${command.action}${query}`, {
      method: command.action === "next" || command.action === "previous" ? "POST" : "PUT",
      headers: { Authorization: `Bearer ${token}`, "Content-Length": "0" },
      signal: AbortSignal.timeout(8000),
    });
  }

  /** Starts signing in a screen. The id is shown as a QR code; the secret stays in that screen's browser. */
  async startPairing(): Promise<{ id: string; secret: string; code: string }> {
    const sql = this.ctx.storage.sql;
    const id = randomToken();
    const secret = randomToken();
    const code = String(crypto.getRandomValues(new Uint32Array(1))[0]! % 10_000).padStart(4, "0");
    const hashed = await digest(secret);
    sql.exec("DELETE FROM pairings WHERE expires <= ?", Date.now());
    sql.exec("DELETE FROM pairings WHERE id NOT IN (SELECT id FROM pairings ORDER BY expires DESC LIMIT ?)", MAX_PAIRINGS - 1);
    sql.exec("INSERT INTO pairings (id, secret, code, expires) VALUES (?, ?, ?, ?)", id, hashed, code, Date.now() + PAIRING_MS);
    return { id, secret, code };
  }

  /** The code lets the owner check that the request comes from the screen in front of them. */
  pairingCode(id: string): string | null {
    const row = this.ctx.storage.sql
      .exec<{ code: string }>("SELECT code FROM pairings WHERE id = ? AND expires > ?", id, Date.now())
      .toArray()[0];
    return row?.code ?? null;
  }

  async approvePairing(device: string | undefined, id: string): Promise<"ok" | "signed-out" | "expired"> {
    if (!(await this.connected(device))) return "signed-out";
    const done = this.ctx.storage.sql.exec("UPDATE pairings SET approved = 1 WHERE id = ? AND expires > ?", id, Date.now());
    return done.rowsWritten > 0 ? "ok" : "expired";
  }

  /** Hands out the device token once, and only to the browser that started the pairing. */
  async claimPairing(secret: string): Promise<{ state: "waiting" | "expired" } | { state: "ok"; device: string }> {
    const hashed = await digest(secret);
    // Made up front: nothing may wait between the check and the writes, or a disconnect could slip in.
    const device = await newDevice();
    const row = this.ctx.storage.sql
      .exec<{ id: string; approved: number }>("SELECT id, approved FROM pairings WHERE secret = ? AND expires > ?", hashed, Date.now())
      .toArray()[0];
    if (!row) return { state: "expired" };
    if (!row.approved) return { state: "waiting" };
    this.ctx.storage.sql.exec("DELETE FROM pairings WHERE id = ?", row.id);
    this.addDevice(device.hash);
    return { state: "ok", device: device.token };
  }

  /** Only looks up the song playing now, so a leaked cookie cannot turn the endpoint into an open lyrics proxy. */
  async lyrics(device: string | undefined, id: string): Promise<Lyrics | "not-current" | "unavailable"> {
    if (!(await this.approved(device))) return "not-current";
    const wantWords = this.env.WORD_TIMING === "on";
    // Kept apart, so changing the setting takes effect at once.
    const key = wantWords ? `words:${id}` : id;
    const row = this.ctx.storage.sql
      .exec<{ body: string }>("SELECT body FROM lyric_cache WHERE id = ? AND expires > ?", key, Date.now())
      .toArray()[0];
    if (row) return JSON.parse(row.body) as Lyrics;

    if (!this.snapshot) await this.current(false);
    const current = this.snapshot?.value;
    if (current?.status !== "track" || current.track.id !== id) return "not-current";
    let lookup = this.lookups.get(key);
    if (!lookup) {
      lookup = this.lookup(current.track, key, wantWords).finally(() => this.lookups.delete(key));
      this.lookups.set(key, lookup);
    }
    return lookup.catch((error: unknown) => {
      console.error("lyrics lookup failed", String(error));
      return "unavailable" as const;
    });
  }

  private async lookup(track: Track, key: string, wantWords: boolean): Promise<Lyrics> {
    const lyrics = await findLyrics(track, wantWords);
    // Disconnected meanwhile: leave nothing behind.
    if (!this.kv.get("owner")) return lyrics;
    const now = Date.now();
    // Anything less than the best available timing is worth asking for again soon.
    const ttl = lyrics.kind === "synced" && (!wantWords || lyrics.lines.some((l) => l.words)) ? 30 * DAY_MS : DAY_MS / 2;
    this.ctx.storage.sql.exec("DELETE FROM lyric_cache WHERE expires <= ?", now);
    this.ctx.storage.sql.exec("INSERT OR REPLACE INTO lyric_cache VALUES (?, ?, ?)", key, JSON.stringify(lyrics), now + ttl);
    return lyrics;
  }
}
